import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useMapPick } from "./useMapPick";
import client from "@/utils/client";
import { toast } from "@/lib/toast";

vi.mock("@/utils/client", () => ({
  default: { relocateVehicle: vi.fn() },
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function setup() {
  const handlers = {
    onAddStartPoint: vi.fn(),
    onMoveStartPoint: vi.fn(),
    onSetStartDestination: vi.fn(),
  };
  const hook = renderHook(() => useMapPick(handlers));
  return { ...hook, handlers };
}

const RELOCATE = { kind: "relocate", vehicleId: "5", vehicleName: "Truck-6" } as const;

describe("useMapPick", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(client.relocateVehicle).mockResolvedValue({ data: undefined });
  });

  it("ignores clicks while nothing is being picked", () => {
    const { result } = setup();
    expect(result.current.handleMapClick([36.8, -1.3])).toBe(false);
  });

  it("relocates to the clicked point in [lat, lng] and closes", async () => {
    const { result } = setup();
    act(() => result.current.start(RELOCATE));
    expect(result.current.active).toBe(true);
    await act(async () => {
      // Map clicks arrive as deck.gl [lng, lat].
      expect(result.current.handleMapClick([36.8, -1.3])).toBe(true);
    });
    expect(client.relocateVehicle).toHaveBeenCalledWith("5", { position: [-1.3, 36.8] });
    expect(result.current.active).toBe(false);
    expect(toast.success).toHaveBeenCalledWith("Truck-6 relocated");
  });

  it("hands the place of an incident to whoever asked", () => {
    const { result } = setup();
    const onPick = vi.fn();
    act(() => result.current.start({ kind: "incident", incidentType: "closure", onPick }));
    act(() => void result.current.handleMapClick([36.8, -1.3]));
    expect(onPick).toHaveBeenCalledExactlyOnceWith([-1.3, 36.8]);
    expect(result.current.active).toBe(false);
  });

  it("hands a scenario point to the field that asked, once", () => {
    const { result, handlers } = setup();
    const onPick = vi.fn();
    act(() => result.current.start({ kind: "scenario-point", key: "a", onPick }));
    act(() => {
      expect(result.current.handleMapClick([36.8, -1.3])).toBe(true);
    });
    expect(onPick).toHaveBeenCalledExactlyOnceWith([-1.3, 36.8]);
    expect(result.current.active).toBe(false);
    expect(handlers.onAddStartPoint).not.toHaveBeenCalled();
  });

  it("stays open on 400 so the next click can try another point", async () => {
    vi.mocked(client.relocateVehicle).mockResolvedValue({
      data: undefined,
      error: "Validation failed: position: outside the road network bounds",
      status: 400,
    });
    const { result } = setup();
    act(() => result.current.start(RELOCATE));
    await act(async () => {
      result.current.handleMapClick([0, 0]);
    });
    expect(result.current.active).toBe(true);
    expect(result.current.relocateError).toEqual({
      vehicleId: "5",
      message: "Validation failed: position: outside the road network bounds",
      status: 400,
    });
    expect(toast.error).toHaveBeenCalledWith(
      "Outside the road network. Pick another point for Truck-6."
    );
  });

  it("closes on 409 and keeps the reason for the vehicle card", async () => {
    vi.mocked(client.relocateVehicle).mockResolvedValue({
      data: undefined,
      error: 'Vehicle "5" is on a job; cancel it first',
      status: 409,
    });
    const { result } = setup();
    act(() => result.current.start(RELOCATE));
    await act(async () => {
      result.current.handleMapClick([36.8, -1.3]);
    });
    expect(result.current.active).toBe(false);
    expect(result.current.relocateError?.status).toBe(409);
    expect(toast.error).toHaveBeenCalledWith("Truck-6 is on a job; cancel the job first");

    act(() => result.current.dismissError());
    expect(result.current.relocateError).toBeNull();
  });

  it("hands start-point clicks to their owners in [lat, lng]", () => {
    const { result, handlers } = setup();
    act(() => result.current.start({ kind: "start-point" }));
    act(() => {
      result.current.handleMapClick([36.8, -1.3]);
    });
    expect(handlers.onAddStartPoint).toHaveBeenCalledWith([-1.3, 36.8]);
    expect(result.current.active).toBe(false);

    act(() => result.current.start({ kind: "start-point-move", key: "k" }));
    act(() => {
      result.current.handleMapClick([36.9, -1.2]);
    });
    expect(handlers.onMoveStartPoint).toHaveBeenCalledWith("k", [-1.2, 36.9]);

    act(() => result.current.start({ kind: "start-destination", key: "k" }));
    act(() => {
      result.current.handleMapClick([36.7, -1.4]);
    });
    expect(handlers.onSetStartDestination).toHaveBeenCalledWith("k", [-1.4, 36.7]);
  });

  it("cancels without calling anything", () => {
    const { result, handlers } = setup();
    act(() => result.current.start({ kind: "start-point" }));
    act(() => result.current.cancel());
    expect(result.current.handleMapClick([1, 1])).toBe(false);
    expect(handlers.onAddStartPoint).not.toHaveBeenCalled();
  });
});
