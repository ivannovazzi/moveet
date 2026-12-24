import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useSubscribeFilter } from "./useSubscribeFilter";
import client from "@/utils/client";
import {
  resetSignalsStore,
  setSignalsWanted,
  useSignalsSubscribed,
} from "@/Map/Signals/signalsStore";
import type { VehicleType } from "@/types";
import type { BoundingBox } from "@moveet/shared-types";

vi.mock("@/utils/client", () => ({
  default: {
    subscribe: vi.fn(),
    onConnectionStateChange: vi.fn(() => () => {}),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  act(() => resetSignalsStore());
  vi.useRealTimers();
});

const fleets = [{ id: "fleet-a" }, { id: "fleet-b" }, { id: "fleet-c" }];
const NONE = new Set<string>();
const NO_TYPES = new Set<VehicleType>();

/** The connection drops and comes back. */
function reconnect(): void {
  const listener = vi.mocked(client.onConnectionStateChange).mock.lastCall?.[0];
  act(() => {
    listener?.({ state: "reconnecting", attempt: 0, maxAttempts: 10 });
    listener?.({ state: "connected", attempt: 0, maxAttempts: 10 });
  });
}

describe("useSubscribeFilter", () => {
  it("sends null when no filters are active", () => {
    renderHook(() => useSubscribeFilter(fleets, new Set(), new Set()));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith(null);
  });

  it("asks for signal changes only while the signals are shown", () => {
    renderHook(() => useSubscribeFilter(fleets, new Set(), new Set()));
    const answered = renderHook(() => useSignalsSubscribed());
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(null);
    expect(answered.result.current).toBe(0);

    act(() => setSignalsWanted(true));
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith({ signals: true });
    // The layer reads the current states once its changes are on the way.
    expect(answered.result.current).toBe(1);

    act(() => setSignalsWanted(false));
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith(null);
  });

  it("has the signals read again after a reconnect, and not each time the map moves", () => {
    const at = (minLat: number): BoundingBox => ({ minLat, maxLat: 1, minLng: 0, maxLng: 1 });
    const answered = renderHook(() => useSignalsSubscribed());
    const { rerender } = renderHook(
      ({ bbox }) => useSubscribeFilter(fleets, NONE, NO_TYPES, bbox),
      { initialProps: { bbox: at(0) } }
    );
    act(() => setSignalsWanted(true));
    act(() => void vi.advanceTimersByTime(200));
    expect(answered.result.current).toBe(1);

    rerender({ bbox: at(0.5) });
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith({ bbox: at(0.5), signals: true });
    expect(answered.result.current).toBe(1);

    reconnect();
    act(() => void vi.advanceTimersByTime(200));
    expect(answered.result.current).toBe(2);
  });

  it("sends the filter again after a reconnect, which the server starts without one", () => {
    const hidden = new Set(["fleet-b"]);
    renderHook(() => useSubscribeFilter(fleets, hidden, new Set()));
    act(() => void vi.advanceTimersByTime(200));
    vi.mocked(client.subscribe).mockClear();

    reconnect();
    act(() => void vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenCalledExactlyOnceWith({ fleetIds: ["fleet-a", "fleet-c"] });
  });

  it("sends fleetIds filter when fleets are hidden", () => {
    const hidden = new Set(["fleet-b"]);

    renderHook(() => useSubscribeFilter(fleets, hidden, new Set()));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({
      fleetIds: ["fleet-a", "fleet-c"],
    });
  });

  it("sends vehicleTypes filter when types are hidden", () => {
    const hiddenTypes = new Set<VehicleType>(["truck", "bus"]);

    renderHook(() => useSubscribeFilter(fleets, new Set(), hiddenTypes));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({
      vehicleTypes: ["car", "motorcycle", "ambulance"],
    });
  });

  it("sends combined filter when both fleet and type are hidden", () => {
    const hiddenFleets = new Set(["fleet-a"]);
    const hiddenTypes = new Set<VehicleType>(["ambulance"]);

    renderHook(() => useSubscribeFilter(fleets, hiddenFleets, hiddenTypes));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({
      fleetIds: ["fleet-b", "fleet-c"],
      vehicleTypes: ["car", "truck", "motorcycle", "bus"],
    });
  });

  it("debounces rapid changes", () => {
    const { rerender } = renderHook(
      ({ hidden }: { hidden: Set<string> }) => useSubscribeFilter(fleets, hidden, new Set()),
      { initialProps: { hidden: new Set<string>() } }
    );

    // Rapid changes before debounce fires
    rerender({ hidden: new Set(["fleet-a"]) });
    rerender({ hidden: new Set(["fleet-a", "fleet-b"]) });

    // Only the last one should fire
    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledTimes(1);
    expect(client.subscribe).toHaveBeenCalledWith({
      fleetIds: ["fleet-c"],
    });
  });

  it("sends bbox filter when bbox is provided", () => {
    const bbox: BoundingBox = {
      minLat: -1.35,
      maxLat: -1.25,
      minLng: 36.75,
      maxLng: 36.85,
    };

    renderHook(() => useSubscribeFilter(fleets, new Set(), new Set(), bbox));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({ bbox });
  });

  it("sends null when bbox is null and no other filters", () => {
    renderHook(() => useSubscribeFilter(fleets, new Set(), new Set(), null));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith(null);
  });

  it("sends combined filter with fleet, type, and bbox", () => {
    const hiddenFleets = new Set(["fleet-a"]);
    const hiddenTypes = new Set<VehicleType>(["bus"]);
    const bbox: BoundingBox = {
      minLat: -1.35,
      maxLat: -1.25,
      minLng: 36.75,
      maxLng: 36.85,
    };

    renderHook(() => useSubscribeFilter(fleets, hiddenFleets, hiddenTypes, bbox));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({
      fleetIds: ["fleet-b", "fleet-c"],
      vehicleTypes: ["car", "truck", "motorcycle", "ambulance"],
      bbox,
    });
  });

  it("re-sends when bbox changes", () => {
    const bbox1: BoundingBox = {
      minLat: -1.35,
      maxLat: -1.25,
      minLng: 36.75,
      maxLng: 36.85,
    };
    const bbox2: BoundingBox = {
      minLat: -1.3,
      maxLat: -1.2,
      minLng: 36.8,
      maxLng: 36.9,
    };

    const { rerender } = renderHook(
      ({ bbox }: { bbox: BoundingBox | null }) =>
        useSubscribeFilter(fleets, new Set(), new Set(), bbox),
      { initialProps: { bbox: bbox1 as BoundingBox | null } }
    );

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({ bbox: bbox1 });

    vi.clearAllMocks();
    rerender({ bbox: bbox2 });

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({ bbox: bbox2 });
  });

  it("omits bbox when not provided (backward compatible)", () => {
    const hiddenFleets = new Set(["fleet-a"]);

    renderHook(() => useSubscribeFilter(fleets, hiddenFleets, new Set()));

    vi.advanceTimersByTime(200);
    expect(client.subscribe).toHaveBeenCalledWith({
      fleetIds: ["fleet-b", "fleet-c"],
    });
  });
});
