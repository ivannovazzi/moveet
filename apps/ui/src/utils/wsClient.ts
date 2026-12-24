import { BINARY_VEHICLES_PROTOCOL, decodeVehicleFrame } from "@moveet/shared-types";
import { isValidMessage } from "./wsTypes";
import { calculateBackoffDelay } from "./backoff";

type HandlerFn<T = unknown> = (data: T) => void;

const MAX_RECONNECT_ATTEMPTS = 10;

/** Channel binary vehicle frames are dispatched on, as `VehicleFrame`. */
export const VEHICLE_FRAME_CHANNEL = "vehicles:binary";

export type ConnectionState = "connecting" | "connected" | "reconnecting" | "disconnected";

export type ConnectionStateInfo = {
  state: ConnectionState;
  attempt: number;
  maxAttempts: number;
};

export type ConnectionStateListener = (info: ConnectionStateInfo) => void;

interface WebSocketClientOptions {
  autoReconnect?: boolean;
  logReconnects?: boolean;
  maxReconnectAttempts?: number;
  logger?: Pick<Console, "log" | "error">;
}

export class WebSocketClient {
  private ws: WebSocket | null = null;
  // biome-ignore lint/suspicious/noExplicitAny: the handler map is intentionally heterogeneous across message types
  private handlers = new Map<string, Set<HandlerFn<any>>>();
  private reconnectAttempts = 0;
  private reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
  private manualClose = false;
  private connectionStateListeners = new Set<ConnectionStateListener>();
  private _connectionState: ConnectionState = "disconnected";
  private hasEverConnected = false;

  constructor(
    private wsUrl: string,
    private options: WebSocketClientOptions = {}
  ) {}

  get connectionState(): ConnectionState {
    return this._connectionState;
  }

  private dispatch(type: string, data: unknown): void {
    const handlers = this.handlers.get(type);
    if (!handlers) return;
    for (const handler of handlers) {
      try {
        handler(data);
      } catch (err) {
        console.error("WS handler error for type:", type, err);
      }
    }
  }

  private setConnectionState(state: ConnectionState) {
    this._connectionState = state;
    const maxAttempts = this.options.maxReconnectAttempts ?? MAX_RECONNECT_ATTEMPTS;
    const info: ConnectionStateInfo = {
      state,
      attempt: this.reconnectAttempts,
      maxAttempts,
    };
    for (const listener of this.connectionStateListeners) {
      listener(info);
    }
  }

  onConnectionStateChange(listener: ConnectionStateListener): () => void {
    this.connectionStateListeners.add(listener);
    return () => {
      this.connectionStateListeners.delete(listener);
    };
  }

  connect() {
    if (this.ws) return; // Already connected
    this.manualClose = false;
    if (!this.hasEverConnected) {
      this.setConnectionState("connecting");
    }
    // Offering the protocol asks for vehicle batches as binary frames. A server
    // that does not know it answers the offer and carries on sending JSON,
    // which is why both kinds of message are accepted below.
    this.ws = new WebSocket(this.wsUrl, [BINARY_VEHICLES_PROTOCOL]);
    this.ws.binaryType = "arraybuffer";

    // Capture reference so closures can detect stale sockets.
    // In React StrictMode, disconnect() + connect() run synchronously,
    // but the old socket's onclose fires asynchronously. Without this
    // guard, the old onclose sets this.ws = null, clobbering the new
    // connection and triggering spurious reconnection.
    const ws = this.ws;

    ws.onmessage = (evt) => {
      if (this.ws !== ws) return;
      try {
        if (typeof evt.data !== "string") {
          const frame = decodeVehicleFrame(evt.data as ArrayBuffer);
          if (frame) this.dispatch(VEHICLE_FRAME_CHANNEL, frame);
          else console.error("Invalid binary WebSocket frame");
          return;
        }
        const msg = JSON.parse(evt.data);

        // Validate message structure
        if (!isValidMessage(msg)) {
          console.error("Invalid WebSocket message structure:", msg);
          return;
        }

        if (msg.type === "connect" || msg.type === "disconnect") {
          this.dispatch(msg.type, {});
        } else {
          this.dispatch(msg.type, msg.data);
        }
      } catch (err) {
        console.error("WS parse error:", err);
      }
    };

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.hasEverConnected = true;
      // Reset reconnect attempts on successful connection
      this.reconnectAttempts = 0;
      this.setConnectionState("connected");
      this.dispatch("connect", {});
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.dispatch("disconnect", {});

      // Do not auto-reconnect if the close was intentional
      if (this.manualClose) {
        this.setConnectionState("disconnected");
        return;
      }

      if (this.options.autoReconnect === false) {
        this.setConnectionState("disconnected");
        return;
      }

      const maxReconnectAttempts = this.options.maxReconnectAttempts ?? MAX_RECONNECT_ATTEMPTS;

      // Implement exponential backoff for reconnection
      if (this.reconnectAttempts < maxReconnectAttempts) {
        this.setConnectionState(this.hasEverConnected ? "reconnecting" : "connecting");
        const delay = calculateBackoffDelay(this.reconnectAttempts);

        if (this.options.logReconnects !== false) {
          const verb = this.hasEverConnected ? "Reconnecting" : "Connecting";
          (this.options.logger ?? console).log(
            `${verb} in ${delay}ms (attempt ${this.reconnectAttempts + 1}/${maxReconnectAttempts})`
          );
        }

        this.reconnectTimeout = setTimeout(() => {
          this.reconnectAttempts++;
          this.connect();
        }, delay);
      } else {
        this.setConnectionState("disconnected");
        (this.options.logger ?? console).error(
          "Max reconnection attempts reached. Please refresh the page."
        );
      }
    };

    ws.onerror = (err) => {
      (this.options.logger ?? console).error("WebSocket error:", err);
      ws.close();
    };
  }

  send(message: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  on<T = unknown>(type: string, handler: HandlerFn<T>) {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    // biome-ignore lint/suspicious/noExplicitAny: handler is stored under an erased message type
    set.add(handler as HandlerFn<any>);
  }

  // biome-ignore lint/suspicious/noExplicitAny: handler param is generic across message types
  off(type: string, handler?: HandlerFn<any>) {
    if (handler) {
      const set = this.handlers.get(type);
      if (set) {
        set.delete(handler);
        if (set.size === 0) this.handlers.delete(type);
      }
    } else {
      this.handlers.delete(type);
    }
  }

  /**
   * Manually retry after the automatic reconnection gave up: resets the
   * attempt counter (so backoff starts fresh) and opens a new connection.
   */
  retry() {
    // No-op while a socket exists — connect() would early-return anyway, and
    // broadcasting "reconnecting" here would leave listeners in a wrong state.
    if (this.ws) return;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.reconnectAttempts = 0;
    // Immediate UI feedback — connect() itself only emits "connecting" on
    // the very first connection.
    this.setConnectionState(this.hasEverConnected ? "reconnecting" : "connecting");
    this.connect();
  }

  disconnect() {
    this.manualClose = true;
    // Clear reconnect timeout when manually disconnecting
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.reconnectAttempts = 0;
    this.hasEverConnected = false;
    this.ws?.close();
    this.ws = null;
    this.setConnectionState("disconnected");
  }
}
