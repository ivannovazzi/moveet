import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearHoveredVehicle, setHoveredVehicle, useHoveredVehicle } from "./hoveredVehicle";

afterEach(() => act(clearHoveredVehicle));

describe("hoveredVehicle", () => {
  it("tells its readers which vehicle is under the pointer, and when none is", () => {
    const { result } = renderHook(() => useHoveredVehicle());
    expect(result.current).toBeUndefined();
    act(() => setHoveredVehicle("v1"));
    expect(result.current).toBe("v1");
    act(clearHoveredVehicle);
    expect(result.current).toBeUndefined();
  });

  it("does not wake its readers while the pointer stays on one vehicle", () => {
    const read = vi.fn(useHoveredVehicle);
    renderHook(read);
    act(() => setHoveredVehicle("v1"));
    const reads = read.mock.calls.length;
    act(() => setHoveredVehicle("v1"));
    expect(read).toHaveBeenCalledTimes(reads);
  });
});
