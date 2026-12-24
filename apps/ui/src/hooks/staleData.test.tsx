import { afterEach, describe, expect, it } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import VehicleList from "@/Controls/Vehicles";
import Inspector from "@/Inspector/Inspector";
import { createVehicle } from "@/test/mocks/types";
import { setStaleSince, useStaleSince, useTrackStaleData } from "./staleData";

afterEach(() => act(() => setStaleSince(null)));

const van = createVehicle({ id: "v1", name: "Van 1", speed: 42, visible: true });
const noop = () => {};

describe("useTrackStaleData", () => {
  it("dates the data while the connection is gone, and clears it after", () => {
    const { rerender } = renderHook(({ stale }) => useTrackStaleData(stale), {
      initialProps: { stale: false },
    });
    const reader = renderHook(() => useStaleSince());
    expect(reader.result.current).toBeNull();

    rerender({ stale: true });
    expect(reader.result.current).toEqual(expect.any(Number));

    rerender({ stale: false });
    expect(reader.result.current).toBeNull();
  });
});

describe("what a vehicle is said to be doing without a connection", () => {
  it("stops calling it moving in the list", () => {
    render(
      <VehicleList
        filter=""
        vehicles={[van]}
        maxSpeed={60}
        vehicleFleetMap={new Map()}
        onFilterChange={noop}
        onSelectVehicle={noop}
        onHoverVehicle={noop}
        onUnhoverVehicle={noop}
      />
    );
    expect(screen.getByText("Moving")).toBeInTheDocument();
    act(() => setStaleSince(1));
    expect(screen.queryByText("Moving")).not.toBeInTheDocument();
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });

  it("stops calling it en route in the inspector", () => {
    render(<Inspector vehicle={van} />);
    expect(screen.getByText("En route")).toBeInTheDocument();
    act(() => setStaleSince(1));
    expect(screen.queryByText("En route")).not.toBeInTheDocument();
    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });
});
