import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { DEFAULT_SPREAD_METERS, toStartPoint, useStartPoints } from "./useStartPoints";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { announceWorldChange } from "@/data/worldChange";
import type { StartPoint } from "@moveet/shared-types";

vi.mock("@/utils/client", () => ({
  default: {
    getStartPoints: vi.fn(),
    setStartPoints: vi.fn(),
    onConnect: vi.fn(),
    offConnect: vi.fn(),
  },
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const DEPOT: StartPoint = {
  vehicleTypes: ["ambulance"],
  position: [-1.29, 36.82],
  spreadMeters: 150,
};

describe("useStartPoints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(client.getStartPoints).mockResolvedValue({ data: { startPoints: [DEPOT] } });
    vi.mocked(client.setStartPoints).mockImplementation(async (startPoints) => ({
      data: { startPoints },
    }));
  });

  it("loads the saved list into a clean draft", async () => {
    const { result } = renderHook(() => useStartPoints());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.draft.map(toStartPoint)).toEqual([DEPOT]);
    expect(result.current.dirty).toBe(false);
  });

  it("adds a point for all vehicles, selected, with a default spread", async () => {
    const { result } = renderHook(() => useStartPoints());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.add([-1.3, 36.8]));
    const added = result.current.draft[1];
    expect(toStartPoint(added)).toEqual({
      all: true,
      position: [-1.3, 36.8],
      spreadMeters: DEFAULT_SPREAD_METERS,
    });
    expect(result.current.selectedKey).toBe(added.key);
    expect(result.current.dirty).toBe(true);
  });

  it("drops the points of the old map, edited or not, after a switch", async () => {
    const { result } = renderHook(() => useStartPoints());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.add([-1.3, 36.8]));
    act(() => announceWorldChange("new-run"));
    expect(result.current.draft).toHaveLength(2);
    vi.mocked(client.getStartPoints).mockResolvedValue({ data: { startPoints: [] } });
    await act(async () => announceWorldChange("map"));
    expect(result.current).toMatchObject({ saved: [], draft: [], selectedKey: null, dirty: false });
  });

  it("saves the whole list without client keys or empty fields", async () => {
    const { result } = renderHook(() => useStartPoints());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const key = result.current.draft[0].key;
    act(() => result.current.update(key, { heading: 90, destination: [-1.28, 36.83] }));
    act(() => result.current.update(key, { destination: undefined }));
    await act(async () => {
      await result.current.save();
    });
    expect(client.setStartPoints).toHaveBeenCalledWith([{ ...DEPOT, heading: 90 }]);
    expect(result.current.dirty).toBe(false);
    expect(toast.success).toHaveBeenCalledWith(
      "1 start point saved; they apply from the next reset"
    );
  });

  it("keeps the draft and shows the simulator's reason when a save is refused", async () => {
    vi.mocked(client.setStartPoints).mockResolvedValue({
      data: undefined,
      error: "Validation failed: startPoints.1.position: outside the road network bounds",
      status: 400,
    });
    const { result } = renderHook(() => useStartPoints());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.add([10, 10]));
    let ok = true;
    await act(async () => {
      ok = await result.current.save();
    });
    expect(ok).toBe(false);
    expect(result.current.draft).toHaveLength(2);
    expect(result.current.dirty).toBe(true);
    expect(result.current.error).toContain("startPoints.1.position");
  });

  it("removes and reverts", async () => {
    const { result } = renderHook(() => useStartPoints());
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.remove(result.current.draft[0].key));
    expect(result.current.draft).toEqual([]);
    act(() => result.current.revert());
    expect(result.current.draft.map(toStartPoint)).toEqual([DEPOT]);
    expect(result.current.dirty).toBe(false);
  });
});
