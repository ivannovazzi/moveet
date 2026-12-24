import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { TrafficRoad, TrafficSnapshot } from "@moveet/shared-types";
import { useTraffic, type Traffic } from "./useTraffic";
import client from "@/utils/client";

vi.mock("@/utils/client", () => ({
  default: {
    getTraffic: vi.fn(),
    onTraffic: vi.fn(),
    offTraffic: vi.fn(),
    onReset: vi.fn(),
    offReset: vi.fn(),
    onConnect: vi.fn(),
    offConnect: vi.fn(),
  },
}));

const snapshot = (seq: number, roads: TrafficRoad[]): { data: TrafficSnapshot } => ({
  data: { seq, ways: 3, driveSide: "left", roads },
});
const shown = (traffic: Traffic | null) => traffic && Array.from(traffic.roads.values());
const send = (seq: number, roads: TrafficRoad[]) =>
  act(() => vi.mocked(client.onTraffic).mock.calls[0][0]({ seq, roads }));

async function loaded(seq: number, roads: TrafficRoad[]) {
  vi.mocked(client.getTraffic).mockResolvedValue(snapshot(seq, roads));
  const { result } = renderHook(() => useTraffic());
  await vi.waitFor(() => expect(result.current).not.toBeNull());
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useTraffic", () => {
  it("has the roads of the snapshot", async () => {
    const roads: TrafficRoad[] = [
      [0, 0, 4, 1],
      [0, 4, 0, 3],
    ];
    const result = await loaded(7, roads);
    expect(shown(result.current)).toEqual(roads);
    expect(result.current).toMatchObject({
      ways: 3,
      driveSide: "left",
      known: roads,
    });
  });

  it("changes only the roads a frame lists, and keeps the rest", async () => {
    const result = await loaded(7, [
      [0, 0, 4, 1],
      [1, 0, 2, 2],
    ]);
    const { known } = result.current as Traffic;
    send(8, [
      [0, 0, 4, 3],
      [2, 0, 5, 4],
      [1, 0, 2, 0],
    ]);
    expect(shown(result.current)).toEqual([
      [0, 0, 4, 3],
      [2, 0, 5, 4],
    ]);
    // What the free-flow layers are built from stays the same array.
    expect(result.current?.known).toBe(known);
    expect(client.getTraffic).toHaveBeenCalledTimes(1);
  });

  it("reads everything again when a frame is missing", async () => {
    const result = await loaded(7, [[0, 0, 4, 1]]);
    vi.mocked(client.getTraffic).mockResolvedValue(snapshot(9, []));
    send(9, []);
    await vi.waitFor(() => expect(shown(result.current)).toEqual([]));
    expect(client.getTraffic).toHaveBeenCalledTimes(2);
  });

  it("applies frames that overtake the snapshot, and not those it already has", async () => {
    let answer: (value: { data: TrafficSnapshot }) => void = () => {};
    vi.mocked(client.getTraffic).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { result } = renderHook(() => useTraffic());
    send(7, [[0, 0, 4, 4]]);
    send(8, [[0, 0, 4, 2]]);
    await act(async () => answer(snapshot(7, [[0, 0, 4, 3]])));
    expect(shown(result.current)).toEqual([[0, 0, 4, 2]]);
    expect(client.getTraffic).toHaveBeenCalledTimes(1);
  });

  it("reads everything again after a reset", async () => {
    const result = await loaded(7, [[0, 0, 4, 3]]);
    vi.mocked(client.getTraffic).mockResolvedValue(snapshot(9, [[0, 0, 4, 1]]));
    act(() => vi.mocked(client.onReset).mock.calls[0][0]({ vehicles: [], directions: [] }));
    await vi.waitFor(() => expect(shown(result.current)).toEqual([[0, 0, 4, 1]]));
  });

  it("shows nothing and says why when it cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(client.getTraffic).mockResolvedValue({
      data: undefined,
      error: "Server error",
    });
    const { result } = renderHook(() => useTraffic());
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith("useTraffic: failed to fetch traffic", "Server error")
    );
    expect(result.current).toBeNull();
    warn.mockRestore();
  });
});
