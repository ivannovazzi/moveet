import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WebSocketClient } from "./wsClient";
import type { ConnectionStateInfo } from "./wsClient";
import { BINARY_VEHICLES_PROTOCOL, encodeVehicleFrame } from "@moveet/shared-types";

// Minimal mock WebSocket that lets us trigger lifecycle events
class MockWebSocket {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((evt: { data: string | ArrayBuffer }) => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  binaryType = "blob";
  protocols: string[] = [];

  close() {
    // Simulate the browser calling onclose asynchronously
    setTimeout(() => this.onclose?.(), 0);
  }
}

let mockInstances: MockWebSocket[] = [];

function createClient() {
  return new WebSocketClient("ws://localhost:5010", {
    autoReconnect: true,
    logReconnects: false,
  });
}

beforeEach(() => {
  mockInstances = [];
  vi.useFakeTimers();

  (globalThis as any).WebSocket = class extends MockWebSocket {
    constructor(_url: string, protocols: string[] = []) {
      super();
      this.protocols = protocols;
      mockInstances.push(this);
    }
  };
});

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as any).WebSocket;
});

describe("WebSocketClient", () => {
  it("manual disconnect() does NOT trigger auto-reconnect", () => {
    const client = createClient();
    client.connect();

    // Simulate server accepting the connection
    const ws = mockInstances[0];
    ws.onopen?.();

    // Now manually disconnect
    client.disconnect();

    // The close() call schedules onclose via setTimeout(0)
    // Advance timers to fire the onclose handler
    vi.advanceTimersByTime(0);

    // No new WebSocket should have been created (only the original one)
    expect(mockInstances).toHaveLength(1);

    // Advance well past the initial reconnect delay to be sure
    vi.advanceTimersByTime(60_000);
    expect(mockInstances).toHaveLength(1);
  });

  it("unexpected close DOES trigger auto-reconnect", () => {
    const client = createClient();
    client.connect();

    const ws = mockInstances[0];
    ws.onopen?.();

    // Simulate an unexpected close (server drops connection)
    ws.onclose?.();

    // Initial backoff is 1000ms; advance past it
    vi.advanceTimersByTime(1_000);

    // A second WebSocket instance should have been created for the reconnect
    expect(mockInstances).toHaveLength(2);
  });

  it("connect() after manual disconnect works normally", () => {
    const client = createClient();
    client.connect();

    const ws1 = mockInstances[0];
    ws1.onopen?.();

    // Manually disconnect
    client.disconnect();
    vi.advanceTimersByTime(0); // flush onclose

    expect(mockInstances).toHaveLength(1);

    // Re-connect
    client.connect();
    expect(mockInstances).toHaveLength(2);

    const ws2 = mockInstances[1];
    ws2.onopen?.();

    // Simulate an unexpected close on the new connection
    ws2.onclose?.();

    // Should auto-reconnect since this was not a manual close
    vi.advanceTimersByTime(1_000);
    expect(mockInstances).toHaveLength(3);
  });

  it("reconnect attempt counter is reset on manual close", () => {
    const client = createClient();
    client.connect();

    const ws = mockInstances[0];
    ws.onopen?.();

    // Simulate several unexpected closes to bump the attempt counter
    ws.onclose?.();
    vi.advanceTimersByTime(1_000); // reconnect attempt 1
    const ws2 = mockInstances[1];
    ws2.onclose?.();
    vi.advanceTimersByTime(2_000); // reconnect attempt 2
    const ws3 = mockInstances[2];
    ws3.onopen?.();

    // Now manually disconnect
    client.disconnect();
    vi.advanceTimersByTime(0);

    // Re-connect and verify reconnect works from attempt 0
    client.connect();
    const ws4 = mockInstances[3];
    ws4.onopen?.();

    // Unexpected close should still reconnect (counter was reset)
    ws4.onclose?.();
    vi.advanceTimersByTime(1_000); // delay should be 1000ms (attempt 0), not escalated
    expect(mockInstances).toHaveLength(5);
  });

  it("retry() resets the attempt counter and reconnects after giving up", () => {
    const states: ConnectionStateInfo[] = [];
    const client = new WebSocketClient("ws://localhost:5010", {
      autoReconnect: true,
      logReconnects: false,
      maxReconnectAttempts: 1,
      logger: { log: () => {}, error: () => {} },
    });
    client.onConnectionStateChange((info) => states.push(info));

    client.connect();
    const ws1 = mockInstances[0];
    ws1.onopen?.();

    // Exhaust the single allowed reconnect attempt
    ws1.onclose?.();
    vi.advanceTimersByTime(1_000); // attempt 1 scheduled & fired
    const ws2 = mockInstances[1];
    ws2.onclose?.(); // attempt 1 fails → max reached
    vi.advanceTimersByTime(60_000);

    expect(client.connectionState).toBe("disconnected");
    expect(mockInstances).toHaveLength(2);

    // Manual retry: counter reset, new connection opened, state shows progress
    client.retry();
    expect(mockInstances).toHaveLength(3);
    expect(client.connectionState).toBe("reconnecting");

    const ws3 = mockInstances[2];
    ws3.onopen?.();
    expect(client.connectionState).toBe("connected");

    // Auto-reconnect works again after a later unexpected close
    ws3.onclose?.();
    vi.advanceTimersByTime(1_000);
    expect(mockInstances).toHaveLength(4);
  });

  it("retry() is a no-op while a socket already exists", () => {
    const client = createClient();
    const states: ConnectionStateInfo[] = [];

    client.connect();
    mockInstances[0].onopen?.();
    expect(client.connectionState).toBe("connected");

    client.onConnectionStateChange((info) => states.push({ ...info }));
    client.retry();

    // No new socket, no state broadcast, still connected
    expect(mockInstances).toHaveLength(1);
    expect(states).toHaveLength(0);
    expect(client.connectionState).toBe("connected");
  });
});

describe("WebSocketClient connection state", () => {
  it("starts in disconnected state", () => {
    const client = createClient();
    expect(client.connectionState).toBe("disconnected");
  });

  it("transitions to connected on successful open", () => {
    const client = createClient();
    const states: ConnectionStateInfo[] = [];
    client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();

    expect(client.connectionState).toBe("connected");
    expect(states).toHaveLength(2);
    expect(states[0]).toEqual({
      state: "connecting",
      attempt: 0,
      maxAttempts: 10,
    });
    expect(states[1]).toEqual({
      state: "connected",
      attempt: 0,
      maxAttempts: 10,
    });
  });

  it("transitions to reconnecting on unexpected close", () => {
    const client = createClient();
    const states: ConnectionStateInfo[] = [];
    client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();
    mockInstances[0].onclose?.();

    expect(client.connectionState).toBe("reconnecting");
    expect(states).toHaveLength(3);
    expect(states[2]).toEqual({
      state: "reconnecting",
      attempt: 0,
      maxAttempts: 10,
    });
  });

  it("transitions to disconnected on manual disconnect", () => {
    const client = createClient();
    const states: ConnectionStateInfo[] = [];
    client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();
    client.disconnect();

    const lastState = states[states.length - 1];
    expect(lastState.state).toBe("disconnected");
    expect(client.connectionState).toBe("disconnected");
  });

  it("transitions to disconnected after max reconnect attempts exhausted", () => {
    const maxAttempts = 3;
    const client = new WebSocketClient("ws://localhost:5010", {
      autoReconnect: true,
      logReconnects: false,
      maxReconnectAttempts: maxAttempts,
    });
    const states: ConnectionStateInfo[] = [];
    client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();

    // Exhaust all reconnect attempts
    for (let i = 0; i < maxAttempts; i++) {
      const ws = mockInstances[mockInstances.length - 1];
      ws.onclose?.();
      // Advance past the backoff delay to trigger reconnect
      vi.advanceTimersByTime(30_000);
    }

    // One more close after all attempts used
    const lastWs = mockInstances[mockInstances.length - 1];
    lastWs.onclose?.();

    expect(client.connectionState).toBe("disconnected");
    const lastState = states[states.length - 1];
    expect(lastState.state).toBe("disconnected");
  });

  it("tracks reconnection attempt number in state info", () => {
    const client = createClient();
    const states: ConnectionStateInfo[] = [];
    client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();

    // First unexpected close — attempt 0
    mockInstances[0].onclose?.();
    vi.advanceTimersByTime(1_000); // triggers reconnect, reconnectAttempts becomes 1

    // Second unexpected close — attempt 1
    mockInstances[1].onclose?.();

    const reconnectingStates = states.filter((s) => s.state === "reconnecting");
    expect(reconnectingStates[0].attempt).toBe(0);
    expect(reconnectingStates[1].attempt).toBe(1);
  });

  it("unsubscribes listener when calling returned cleanup function", () => {
    const client = createClient();
    const states: ConnectionStateInfo[] = [];
    const unsubscribe = client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();
    expect(states).toHaveLength(2); // connecting + connected

    unsubscribe();

    // This should NOT trigger the listener
    client.disconnect();
    expect(states).toHaveLength(2); // no new events after unsubscribe
  });

  it("transitions to disconnected when autoReconnect is false", () => {
    const client = new WebSocketClient("ws://localhost:5010", {
      autoReconnect: false,
      logReconnects: false,
    });
    const states: ConnectionStateInfo[] = [];
    client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();
    mockInstances[0].onclose?.();

    expect(client.connectionState).toBe("disconnected");
    expect(states[states.length - 1].state).toBe("disconnected");
  });

  it("returns to connected after successful reconnect", () => {
    const client = createClient();
    const states: ConnectionStateInfo[] = [];
    client.onConnectionStateChange((info) => states.push({ ...info }));

    client.connect();
    mockInstances[0].onopen?.();

    // Unexpected close
    mockInstances[0].onclose?.();
    expect(client.connectionState).toBe("reconnecting");

    // Advance to trigger reconnect
    vi.advanceTimersByTime(1_000);

    // Reconnect succeeds
    mockInstances[1].onopen?.();
    expect(client.connectionState).toBe("connected");

    const stateSequence = states.map((s) => s.state);
    expect(stateSequence).toEqual(["connecting", "connected", "reconnecting", "connected"]);
  });
});

describe("WebSocketClient vehicle encodings", () => {
  const vehicle = {
    id: "v1",
    name: "Unit 1",
    type: "car" as const,
    position: [-1.25, 36.75] as [number, number],
    speed: 30,
    heading: 90,
  };

  function connected() {
    const client = createClient();
    client.connect();
    const onFrame = vi.fn();
    const onVehicles = vi.fn();
    client.on("vehicles:binary", onFrame);
    client.on("vehicles", onVehicles);
    return { ws: mockInstances[0], onFrame, onVehicles };
  }

  it("offers the binary protocol and asks for array buffers", () => {
    const { ws } = connected();
    expect(ws.protocols).toEqual([BINARY_VEHICLES_PROTOCOL]);
    expect(ws.binaryType).toBe("arraybuffer");
  });

  it("decodes binary frames on their own channel", () => {
    const { ws, onFrame, onVehicles } = connected();
    const definition = { handle: 4, id: "v1", name: "Unit 1", type: "car" as const };
    ws.onmessage?.({ data: encodeVehicleFrame(9, [vehicle], [4], [definition]).buffer });
    expect(onVehicles).not.toHaveBeenCalled();
    const frame = onFrame.mock.calls[0][0];
    expect([frame.epoch, frame.count, frame.handles[0]]).toEqual([9, 1, 4]);
    expect(frame.definitions).toEqual([definition]);
  });

  it("still takes JSON batches, from a replay or a server that has no binary frames", () => {
    const { ws, onFrame, onVehicles } = connected();
    ws.onmessage?.({ data: JSON.stringify({ type: "vehicles", data: [vehicle] }) });
    expect(onVehicles).toHaveBeenCalledWith([vehicle]);
    expect(onFrame).not.toHaveBeenCalled();
  });

  it("reports a binary message it cannot read and carries on", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ws, onFrame } = connected();
    ws.onmessage?.({ data: new ArrayBuffer(3) });
    expect(onFrame).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("WebSocketClient handler registration", () => {
  it("off(type, handler) removes only that handler, leaving co-registered handlers active", () => {
    const client = createClient();
    client.connect();
    const ws = mockInstances[0];

    const a = vi.fn();
    const b = vi.fn();
    client.on("connect", a);
    client.on("connect", b);

    // Targeted removal — App relies on this so its cleanup does not wipe
    // "connect"/"reset" handlers registered by other hooks (e.g. useDirections).
    client.off("connect", a);

    ws.onopen?.(); // dispatches "connect" to all registered handlers

    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("off(type) with no handler removes ALL handlers for that type", () => {
    const client = createClient();
    client.connect();
    const ws = mockInstances[0];

    const a = vi.fn();
    const b = vi.fn();
    client.on("connect", a);
    client.on("connect", b);

    client.off("connect"); // no handler arg → removes the whole set

    ws.onopen?.();

    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
  });

  it("delivers map build progress (`mapjob`) frames to their handlers", () => {
    const client = createClient();
    client.connect();
    const ws = mockInstances[0];
    const handler = vi.fn();
    client.on("mapjob", handler);

    const job = { id: "job-1", status: "running", step: "download", progress: 0.5 };
    ws.onmessage?.({ data: JSON.stringify({ type: "mapjob", data: job }) });

    expect(handler).toHaveBeenCalledWith(job);
  });
});
