import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import client from "@/utils/client";
import type { VehicleType } from "@/types";
import ViewportSubscription, { setViewport } from "./ViewportSubscription";

vi.mock("@/utils/client", () => ({
  default: { subscribe: vi.fn(), onConnectionStateChange: vi.fn(() => () => {}) },
}));

const FLEETS = [
  { id: "f1", name: "One", color: "#fff", source: "local" as const, vehicleIds: [] },
  { id: "f2", name: "Two", color: "#000", source: "local" as const, vehicleIds: [] },
];
const NONE = new Set<string>();
const NO_TYPES = new Set<VehicleType>();
const box = (minLat: number) => ({ minLat, maxLat: 2, minLng: 0, maxLng: 1 });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  act(() => setViewport(null));
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("ViewportSubscription", () => {
  it("subscribes to where a pan ends, without rendering what is around it", () => {
    const parent = vi.fn();
    function Parent() {
      parent();
      return (
        <ViewportSubscription fleets={FLEETS} hiddenFleetIds={NONE} hiddenVehicleTypes={NO_TYPES} />
      );
    }
    render(<Parent />);
    act(() => setViewport(box(0)));
    act(() => setViewport(box(1)));
    act(() => vi.advanceTimersByTime(200));

    expect(client.subscribe).toHaveBeenCalledExactlyOnceWith({ bbox: box(1) });
    expect(parent).toHaveBeenCalledTimes(1);
  });

  it("keeps the viewport when a fleet is hidden", () => {
    const { rerender } = render(
      <ViewportSubscription fleets={FLEETS} hiddenFleetIds={NONE} hiddenVehicleTypes={NO_TYPES} />
    );
    act(() => setViewport(box(1)));
    rerender(
      <ViewportSubscription
        fleets={FLEETS}
        hiddenFleetIds={new Set(["f2"])}
        hiddenVehicleTypes={NO_TYPES}
      />
    );
    act(() => vi.advanceTimersByTime(200));
    expect(client.subscribe).toHaveBeenLastCalledWith({ fleetIds: ["f1"], bbox: box(1) });
  });
});
