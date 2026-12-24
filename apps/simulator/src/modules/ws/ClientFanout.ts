import type { WebSocketServer, WebSocket } from "ws";
import type { VehicleDTO, SubscribeFilter } from "../../types";
import {
  BINARY_VEHICLES_PROTOCOL,
  encodeVehicleFrame,
  type VehicleDefinition,
  type WsDataMessageType,
  type WsMessageMap,
} from "@moveet/shared-types";
import { WS_BROADCASTER } from "../../constants";
import { recordWsDroppedFlush, recordWsBackpressureDisconnect } from "../../metrics";
import logger from "../../utils/logger";
import { withoutEdges } from "../../utils/serializer";
import { SentState } from "./SentState";
import { VehicleHandles } from "./VehicleHandles";

/**
 * WebSocket readyState constants.
 * We define our own enum to avoid importing the ws module's OPEN constant
 * which varies by environment.
 */
const WebSocketReadyState = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

/** How a serialized `signals` message starts. */
const SIGNALS_FRAME = '{"type":"signals"';

/** What a message is to clients that declined route edges; undefined when that is the same. */
function withoutRouteEdges<K extends WsDataMessageType>(type: K, data: WsMessageMap[K]) {
  switch (type) {
    case "direction":
      return withoutEdges(data as WsMessageMap["direction"]);
    case "reset": {
      const reset = data as WsMessageMap["reset"];
      return { ...reset, directions: reset.directions.map(withoutEdges) };
    }
    case "vehicle:rerouted": {
      const { vehicleId, incidentId } = data as WsMessageMap["vehicle:rerouted"];
      return { vehicleId, incidentId };
    }
    default:
      return undefined;
  }
}

/**
 * Per-client tracking state for backpressure, delta updates, and heartbeat.
 */
interface ClientState {
  /** What this client was last sent; absent until its first batch. */
  sent?: SentState;
  /** Number of consecutive flushes this client was skipped due to backpressure. */
  droppedFlushes: number;
  /** Timestamp (ms) of the last pong received from this client. */
  lastPong: number;
  /** Timestamp (ms) of the last ping sent to this client. 0 means no ping sent yet. */
  lastPingSent: number;
  /** Optional subscribe filter. When set, only matching vehicles are sent. */
  filter?: SubscribeFilter;
  /** Equal for clients whose filters select the same vehicles. */
  filterKey: string;
}

/** Clients that want the same vehicles in the same encoding. */
interface Audience {
  clients: WebSocket[];
  binary: boolean;
  filter?: SubscribeFilter;
}

/** One flush: the vehicles plus the columns every audience filters on. */
interface Batch {
  vehicles: VehicleDTO[];
  handles: Uint32Array;
  lat: Float64Array;
  lng: Float64Array;
  /**
   * `JSON.stringify` of each vehicle, filled in as audiences need them. Only
   * present when several JSON audiences overlap; for a single one, serializing
   * the whole message at once is faster.
   */
  json?: string[];
}

export interface ClientFanoutOptions {
  /** Interval between ping frames in milliseconds. 0 disables the heartbeat. */
  pingIntervalMs: number;
  /** Time to wait for pong before closing the connection (ms). */
  pongTimeoutMs: number;
}

/**
 * The valuable, already-built per-client fan-out engine, extracted so the
 * in-process broadcaster AND the standalone WS gateway share one
 * implementation instead of copy-pasting it.
 *
 * Owns everything that scales with clients and vehicles: per-client delta
 * filtering, bbox/subscribe filtering, backpressure (64KB buffer cap,
 * disconnect after too many dropped flushes), encoding (JSON, or binary frames
 * for clients that negotiated them), and the ping/pong heartbeat.
 *
 * Clients with the same filter and encoding are served together: the batch is
 * filtered and encoded once and every one of them is handed the same buffer.
 *
 * It does NOT own the flush timer or the inbound message buffer - that stays
 * with the caller (the broadcaster batches at 10Hz; the gateway pushes each
 * batch it receives off the bus). The caller hands it the already-deduplicated
 * vehicle array via {@link fanoutVehicles}.
 */
export class ClientFanout {
  private readonly wss: WebSocketServer;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly clientStates: WeakMap<WebSocket, ClientState> = new WeakMap();
  private readonly handles = new VehicleHandles();
  private readonly trackedVehicles = new Set<string>();
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(wss: WebSocketServer, options: ClientFanoutOptions) {
    this.wss = wss;
    this.pingIntervalMs = options.pingIntervalMs;
    this.pongTimeoutMs = options.pongTimeoutMs;
  }

  /** Starts the ping/pong heartbeat timer (no-op when pingIntervalMs is 0). */
  startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    if (this.pingIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => this.heartbeat(), this.pingIntervalMs);
    }
  }

  /** Stops the heartbeat timer and forgets every vehicle. */
  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearIndex();
  }

  /** Registers a client for heartbeat tracking. Call this when a client connects. */
  trackClient(client: WebSocket): void {
    const state = this.getClientState(client);
    state.lastPong = Date.now();
    client.on("pong", () => {
      const s = this.clientStates.get(client);
      if (s) {
        s.lastPong = Date.now();
      }
    });
  }

  /**
   * Notes that a vehicle exists. Its position is not needed: bbox filters are
   * tested against the batch itself, which is cheaper than keeping a grid of
   * every vehicle current (see scripts/bench/fanout.mts).
   */
  indexVehicle(id: string, _lat: number, _lng: number): void {
    this.trackedVehicles.add(id);
  }

  /** Notes that a vehicle is gone. */
  removeVehicle(vehicleId: string): void {
    this.trackedVehicles.delete(vehicleId);
  }

  /**
   * Forgets every vehicle (e.g. on simulation reset). Clients are sent the new
   * roster from scratch, and binary clients a new epoch with it.
   */
  clearIndex(): void {
    this.trackedVehicles.clear();
    this.handles.reset();
  }

  /**
   * Sets or clears a subscribe filter for a specific client.
   * Passing null removes the filter (client receives all vehicle updates).
   */
  setClientFilter(client: WebSocket, filter: SubscribeFilter | null): void {
    const state = this.getClientState(client);
    state.filter = filter ?? undefined;
    // These pick messages, not vehicles, so they must not split an audience.
    const { signals: _signals, routeEdges: _routeEdges, ...vehicleFilter } = filter ?? {};
    const key = JSON.stringify(vehicleFilter);
    state.filterKey = key === "{}" ? "" : key;
  }

  /**
   * Sends a non-vehicle message immediately to all connected clients.
   * Typed against the shared WS contract: `type` and `data` must agree.
   */
  broadcast<K extends WsDataMessageType>(type: K, data: WsMessageMap[K]): void {
    if (this.wss.clients.size === 0) return;
    const declined = [...this.wss.clients].filter((client) => this.declinesRouteEdges(client));
    const lean = declined.length > 0 ? withoutRouteEdges(type, data) : undefined;
    if (!lean) {
      this.broadcastRaw(JSON.stringify({ type, data }));
      return;
    }
    const message = JSON.stringify({ type, data: lean });
    for (const client of declined) {
      if (client.readyState === WebSocketReadyState.OPEN) this.safeSend(client, message);
    }
    if (declined.length === this.wss.clients.size) return;
    const full = JSON.stringify({ type, data });
    for (const client of this.wss.clients) {
      if (this.declinesRouteEdges(client)) continue;
      if (client.readyState === WebSocketReadyState.OPEN) this.safeSend(client, full);
    }
  }

  private declinesRouteEdges(client: WebSocket): boolean {
    return this.clientStates.get(client)?.filter?.routeEdges === false;
  }

  /**
   * Sends an already-serialized `{type,data}` JSON string to all open clients.
   * Used by the gateway to forward control/non-vehicle frames it reads off the
   * bus without re-parsing them.
   */
  broadcastRaw(message: string): void {
    // Only for clients that asked. Read off the frame itself, so it holds for
    // the ones the gateway forwards too.
    const optIn = message.startsWith(SIGNALS_FRAME);
    for (const client of this.wss.clients) {
      if (optIn && !this.clientStates.get(client)?.filter?.signals) continue;
      if (client.readyState === WebSocketReadyState.OPEN) {
        this.safeSend(client, message);
      }
    }
  }

  /**
   * Sends a non-vehicle message immediately to a single client.
   * Typed against the shared WS contract: `type` and `data` must agree.
   */
  sendTo<K extends WsDataMessageType>(client: WebSocket, type: K, data: WsMessageMap[K]): void {
    if (client.readyState === WebSocketReadyState.OPEN) {
      this.safeSend(client, JSON.stringify({ type, data }));
    }
  }

  /**
   * Fans a batch of (already deduplicated) vehicle updates out to every open
   * client: backpressure per client, then filtering, delta check and encoding
   * once per audience. This is the hot path.
   */
  fanoutVehicles(vehicles: VehicleDTO[]): void {
    if (vehicles.length === 0) return;

    const audiences = new Map<string, Audience>();
    for (const client of this.wss.clients) {
      if (client.readyState !== WebSocketReadyState.OPEN) continue;
      const state = this.getClientState(client);
      if (this.isBackpressured(client, state)) continue;

      const binary = client.protocol === BINARY_VEHICLES_PROTOCOL;
      const key = `${binary ? "binary" : "json"}:${state.filterKey}`;
      const audience = audiences.get(key);
      if (audience) audience.clients.push(client);
      else audiences.set(key, { clients: [client], binary, filter: state.filter });
    }
    if (audiences.size === 0) return;

    const batch = this.prepareBatch(vehicles, audiences.values());
    for (const audience of audiences.values()) {
      // A client that has had nothing yet needs everything; the others only
      // what changed. From the next flush on they are served together.
      const [fresh, known] = [[], []] as [WebSocket[], WebSocket[]];
      for (const client of audience.clients) {
        const sent = this.getClientState(client).sent;
        (sent?.epoch === this.handles.epoch ? known : fresh).push(client);
      }
      if (fresh.length > 0) {
        this.deliver(batch, { ...audience, clients: fresh }, new SentState(this.handles.epoch));
      }
      if (known.length > 0) {
        this.deliver(batch, { ...audience, clients: known }, this.commonState(known));
      }
    }
  }

  /** Number of currently connected clients. */
  get clientCount(): number {
    return this.wss.clients.size;
  }

  /** Number of vehicles the fan-out knows of. */
  get indexedVehicleCount(): number {
    return this.trackedVehicles.size;
  }

  /**
   * Sends a message to a client, swallowing send errors so one failing
   * socket cannot abort iteration over the remaining clients.
   * Returns true if the send did not throw.
   */
  private safeSend(client: WebSocket, message: string | Uint8Array, asText = false): boolean {
    try {
      // Bytes go out as a binary frame unless told that they are JSON text.
      if (asText) client.send(message, { binary: false });
      else client.send(message);
      return true;
    } catch (error) {
      logger.warn(`WebSocket send failed: ${error}`);
      return false;
    }
  }

  /** Returns or initializes the per-client tracking state. */
  private getClientState(client: WebSocket): ClientState {
    let state = this.clientStates.get(client);
    if (!state) {
      state = {
        droppedFlushes: 0,
        lastPong: 0,
        lastPingSent: 0,
        filterKey: "",
      };
      this.clientStates.set(client, state);
    }
    return state;
  }

  /** Skips a client that is not keeping up, and lets go of it in the end. */
  private isBackpressured(client: WebSocket, state: ClientState): boolean {
    if (client.bufferedAmount > WS_BROADCASTER.BACKPRESSURE_THRESHOLD) {
      state.droppedFlushes++;
      recordWsDroppedFlush();
      if (state.droppedFlushes > WS_BROADCASTER.MAX_DROPPED_FLUSHES) {
        recordWsBackpressureDisconnect();
        client.close();
      }
      return true;
    }
    return false;
  }

  private prepareBatch(vehicles: VehicleDTO[], audiences: Iterable<Audience>): Batch {
    const batch: Batch = {
      vehicles,
      handles: new Uint32Array(vehicles.length),
      lat: new Float64Array(vehicles.length),
      lng: new Float64Array(vehicles.length),
    };
    vehicles.forEach((v, i) => {
      batch.handles[i] = this.handles.resolve(v);
      batch.lat[i] = v.position[0];
      batch.lng[i] = v.position[1];
    });
    if ([...audiences].filter((audience) => !audience.binary).length > 1) batch.json = [];
    return batch;
  }

  /**
   * One state that holds for all of `clients` and that nobody else holds.
   * Clients of one audience can know different things: one joined later, or
   * missed a flush. What they disagree on is treated as unsent, which brings
   * them back together with the next update of the vehicles concerned.
   */
  private commonState(clients: WebSocket[]): SentState {
    const distinct = new Set(clients.map((client) => this.getClientState(client).sent!));
    let common: SentState | undefined;
    for (const sent of distinct) {
      if (common) common.intersect(sent);
      else common = distinct.size === 1 && sent.holders === clients.length ? sent : sent.clone();
    }
    return common!;
  }

  private hold(client: WebSocket, sent: SentState): void {
    const state = this.getClientState(client);
    if (state.sent === sent) return;
    if (state.sent) state.sent.holders--;
    state.sent = sent;
    sent.holders++;
  }

  /** Filter and encode the batch once, then send it to the whole audience. */
  private deliver(batch: Batch, audience: Audience, sent: SentState): void {
    sent.reserve(this.handles.size);
    const selected = this.select(batch, audience.filter, sent);
    if (selected.length === 0) {
      for (const client of audience.clients) this.hold(client, sent);
      return;
    }

    const { clients, binary } = audience;
    const payload = binary
      ? this.encodeBinary(batch, selected, sent)
      : this.encodeJson(batch, selected, clients.length > 1);
    // Guard each send so one failing socket cannot abort the flush for the
    // others. A client whose send failed keeps the state from before it, so
    // the vehicles are sent again once the socket recovers (or is closed).
    const failed: WebSocket[] = [];
    for (const client of clients) {
      const ok = this.safeSend(client, payload, !binary && typeof payload !== "string");
      if (ok) this.getClientState(client).droppedFlushes = 0;
      else failed.push(client);
    }
    if (failed.length > 0) {
      const before = sent.clone();
      for (const client of failed) this.hold(client, before);
    }

    for (const i of selected) {
      const handle = batch.handles[i];
      sent.lat[handle] = batch.lat[i];
      sent.lng[handle] = batch.lng[i];
      if (binary) sent.revision[handle] = this.handles.revision(handle);
    }
    for (const client of clients) {
      if (!failed.includes(client)) this.hold(client, sent);
    }
  }

  /**
   * Indexes of the vehicles that pass the filter and moved further than the
   * delta threshold since they were last sent.
   */
  private select(batch: Batch, filter: SubscribeFilter | undefined, sent: SentState): number[] {
    const { vehicles, handles, lat, lng } = batch;
    const threshold = WS_BROADCASTER.POSITION_DELTA_THRESHOLD;
    const bbox = filter?.bbox;
    const fleetIds = filter?.fleetIds?.length ? filter.fleetIds : undefined;
    const vehicleTypes = filter?.vehicleTypes?.length ? filter.vehicleTypes : undefined;
    const selected: number[] = [];
    for (let i = 0; i < vehicles.length; i++) {
      if (
        bbox &&
        (lat[i] < bbox.minLat ||
          lat[i] > bbox.maxLat ||
          lng[i] < bbox.minLng ||
          lng[i] > bbox.maxLng)
      ) {
        continue;
      }
      const handle = handles[i];
      if (
        Math.abs(lat[i] - sent.lat[handle]) < threshold &&
        Math.abs(lng[i] - sent.lng[handle]) < threshold
      ) {
        continue;
      }
      const { fleetId, type } = vehicles[i];
      if (fleetIds && !(fleetId && fleetIds.includes(fleetId))) continue;
      if (vehicleTypes && !vehicleTypes.includes(type)) continue;
      selected.push(i);
    }
    return selected;
  }

  private encodeJson(batch: Batch, selected: number[], shared: boolean): string | Uint8Array {
    const { vehicles, json } = batch;
    let message: string;
    if (json) {
      let data = "";
      for (const i of selected) {
        json[i] ??= JSON.stringify(vehicles[i]);
        data += data ? `,${json[i]}` : json[i];
      }
      message = `{"type":"vehicles","data":[${data}]}`;
    } else {
      message = JSON.stringify({ type: "vehicles", data: selected.map((i) => vehicles[i]) });
    }
    // Converted to UTF-8 here, or `ws` would do it again for every client.
    return shared ? Buffer.from(message) : message;
  }

  private encodeBinary(batch: Batch, selected: number[], sent: SentState): Uint8Array {
    const definitions: VehicleDefinition[] = [];
    const handles = selected.map((i) => {
      const handle = batch.handles[i];
      if (sent.revision[handle] !== this.handles.revision(handle)) {
        definitions.push(this.handles.definition(handle));
      }
      return handle;
    });
    return encodeVehicleFrame(
      this.handles.epoch,
      selected.map((i) => batch.vehicles[i]),
      handles,
      definitions
    );
  }

  /**
   * Sends a ping to every connected client and terminates those that have not
   * responded with a pong since the last ping within the configured timeout.
   */
  private heartbeat(): void {
    const now = Date.now();

    for (const client of this.wss.clients) {
      if (client.readyState !== WebSocketReadyState.OPEN) continue;

      const state = this.getClientState(client);

      // If we never tracked this client via trackClient(), initialize lastPong now
      // so the client is not immediately considered unresponsive.
      if (state.lastPong === 0) {
        state.lastPong = now;
      }

      // Check if a previously sent ping went unanswered past the timeout
      if (
        state.lastPingSent > 0 &&
        state.lastPong < state.lastPingSent &&
        now - state.lastPingSent >= this.pongTimeoutMs
      ) {
        client.terminate();
        continue;
      }

      // Send a new ping and record when we sent it
      client.ping();
      state.lastPingSent = now;
    }
  }
}
