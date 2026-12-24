import { expect, it, vi } from "vitest";

const { ws, handlers } = vi.hoisted(() => {
  const handlers = new Map<string, () => void>();
  return {
    handlers,
    ws: { on: vi.fn((type: string, fn: () => void) => handlers.set(type, fn)), send: vi.fn() },
  };
});
vi.mock("./wsClient", () => ({
  VEHICLE_FRAME_CHANNEL: "vehicles:binary",
  WebSocketClient: function () {
    return ws;
  },
}));

import client from "./client";

const lastSent = () => ws.send.mock.lastCall?.[0];

it("declines route edges from the first moment, and repeats the filter on every connection", () => {
  const connect = handlers.get("connect")!;
  connect();
  expect(lastSent()).toEqual({ type: "subscribe", filter: { routeEdges: false } });

  client.subscribe({ fleetIds: ["f1"] });
  const filter = { fleetIds: ["f1"], routeEdges: false };
  expect(lastSent()).toEqual({ type: "subscribe", filter });

  // A new socket knows nothing of what the old one was told.
  ws.send.mockClear();
  connect();
  expect(ws.send.mock.calls).toEqual([[{ type: "subscribe", filter }]]);

  client.subscribe(null);
  expect(lastSent()).toEqual({ type: "subscribe", filter: { routeEdges: false } });
});
