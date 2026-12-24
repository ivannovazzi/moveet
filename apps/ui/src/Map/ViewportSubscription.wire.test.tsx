import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetSignalsStore, setSignalsWanted } from "@/Map/Signals/signalsStore";
import type { VehicleType } from "@/types";
import type { ConnectionStateInfo, ConnectionStateListener } from "@/utils/wsClient";

const ws = vi.hoisted(() => {
  const listeners = new Set<ConnectionStateListener>();
  const onConnect = new Set<() => void>();
  return {
    listeners,
    onConnect,
    send: vi.fn(),
    on: (type: string, handler: () => void) => {
      if (type === "connect") onConnect.add(handler);
    },
    onConnectionStateChange: (listener: ConnectionStateListener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
vi.mock("@/utils/wsClient", () => ({
  VEHICLE_FRAME_CHANNEL: "vehicles:binary",
  WebSocketClient: function () {
    return ws;
  },
}));

import ViewportSubscription, { setViewport } from "./ViewportSubscription";

const FLEETS = [
  { id: "f1", name: "One", color: "#fff", source: "local" as const, vehicleIds: [] },
  { id: "f2", name: "Two", color: "#000", source: "local" as const, vehicleIds: [] },
];
const bbox = { minLat: 0, maxLat: 1, minLng: 0, maxLng: 1 };

/** What went over the socket while `action` ran and the debounce after it. */
function sent(action: () => void): unknown[] {
  ws.send.mockClear();
  act(action);
  act(() => void vi.advanceTimersByTime(200));
  return ws.send.mock.calls.map(([message]) => message.filter);
}
const connection = (state: ConnectionStateInfo["state"]) => {
  for (const listener of [...ws.listeners]) listener({ state, attempt: 0, maxAttempts: 10 });
  // The other way to hear of it. Two listeners would send the filter twice.
  if (state === "connected") for (const handler of ws.onConnect) handler();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  act(() => {
    setViewport(null);
    resetSignalsStore();
  });
  vi.useRealTimers();
});

it("declines route edges in every filter it sends, and sends one on each connection", () => {
  const mounted = sent(() => {
    render(
      <ViewportSubscription
        fleets={FLEETS}
        hiddenFleetIds={new Set(["f2"])}
        hiddenVehicleTypes={new Set<VehicleType>()}
      />
    );
  });
  expect(mounted).toEqual([{ fleetIds: ["f1"], routeEdges: false }]);

  expect(sent(() => setSignalsWanted(true))).toEqual([
    { fleetIds: ["f1"], signals: true, routeEdges: false },
  ]);

  const everything = { fleetIds: ["f1"], bbox, signals: true, routeEdges: false };
  expect(sent(() => setViewport(bbox))).toEqual([everything]);

  // A restarted simulator knows nothing of what the old one was told.
  expect(
    sent(() => {
      connection("reconnecting");
      connection("connected");
    })
  ).toEqual([everything]);
});
