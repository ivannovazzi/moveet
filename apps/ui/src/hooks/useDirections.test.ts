import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import React, { useState } from "react";
import { HOVER_REST_MS, useDirections } from "./useDirections";
import type { DirectionMap } from "@/data/context";
import { DirectionContext } from "@/data/context";
import type { EtaBreakdown, Route, VehicleDirection, VehicleEtaUpdate } from "@/types";
import client from "@/utils/client";

vi.mock("@/utils/client", () => ({
  default: {
    getDirections: vi.fn(),
    getDirection: vi.fn(),
    onDirection: vi.fn(),
    onConnect: vi.fn(),
    onReset: vi.fn(),
    onWaypointReached: vi.fn(),
    onRouteCompleted: vi.fn(),
    offDirection: vi.fn(),
    onEta: vi.fn(),
    offEta: vi.fn(),
    offConnect: vi.fn(),
    offReset: vi.fn(),
    offWaypointReached: vi.fn(),
    offRouteCompleted: vi.fn(),
    onReplayStatus: vi.fn(),
    offReplayStatus: vi.fn(),
  },
}));

function createRoute(overrides: Partial<Route> = {}): Route {
  return {
    edges: [],
    distance: 100,
    ...overrides,
  };
}

function createWrapper() {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    const [directions, setDirections] = useState<DirectionMap>(new Map());
    return React.createElement(
      DirectionContext.Provider,
      {
        value: {
          directions,
          setDirections,
        },
      },
      children
    );
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(client.getDirections).mockResolvedValue({ data: undefined });
  vi.mocked(client.onDirection).mockImplementation(() => {});
});

describe("useDirections", () => {
  it("returns initial empty directions map", () => {
    const { result } = renderHook(() => useDirections(), {
      wrapper: createWrapper(),
    });

    expect(result.current).toBeInstanceOf(Map);
    expect(result.current.size).toBe(0);
  });

  it("fetches directions on mount and populates the map", async () => {
    const route1 = createRoute({ distance: 200 });
    const route2 = createRoute({ distance: 350 });
    const directions: VehicleDirection[] = [
      { vehicleId: "v1", route: route1, eta: 60 },
      { vehicleId: "v2", route: route2, eta: 120 },
    ];

    vi.mocked(client.getDirections).mockResolvedValue({ data: directions });

    const { result } = renderHook(() => useDirections(), {
      wrapper: createWrapper(),
    });

    // Wait for the promise to resolve and state to update
    await act(async () => {
      await vi.mocked(client.getDirections).mock.results[0].value;
    });

    expect(client.getDirections).toHaveBeenCalledOnce();
    expect(result.current.size).toBe(2);
    expect(result.current.get("v1")?.route).toBe(route1);
    expect(result.current.get("v2")?.route).toBe(route2);
  });

  it("handles WS direction updates via onDirection callback", async () => {
    vi.mocked(client.getDirections).mockResolvedValue({ data: [] });

    const { result } = renderHook(() => useDirections(), {
      wrapper: createWrapper(),
    });

    // Wait for initial fetch
    await act(async () => {
      await vi.mocked(client.getDirections).mock.results[0].value;
    });

    // Grab the onDirection handler that the hook registered
    const onDirectionMock = vi.mocked(client.onDirection);
    expect(onDirectionMock).toHaveBeenCalledOnce();
    const handler = onDirectionMock.mock.calls[0][0];

    const wsRoute = createRoute({ distance: 500 });

    act(() => {
      handler({ vehicleId: "ws-v1", route: wsRoute, eta: 45 });
    });

    expect(result.current.size).toBe(1);
    expect(result.current.get("ws-v1")?.route).toBe(wsRoute);

    // Verify a second WS update adds to the map without removing the first
    const wsRoute2 = createRoute({ distance: 750 });

    act(() => {
      handler({ vehicleId: "ws-v2", route: wsRoute2, eta: 90 });
    });

    expect(result.current.size).toBe(2);
    expect(result.current.get("ws-v1")?.route).toBe(wsRoute);
    expect(result.current.get("ws-v2")?.route).toBe(wsRoute2);
  });

  it("handles getDirections returning no data gracefully", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(client.getDirections).mockResolvedValue({ data: undefined });

    const { result } = renderHook(() => useDirections(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await vi.mocked(client.getDirections).mock.results[0].value;
    });

    expect(result.current.size).toBe(0);
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("handles waypoint:reached by updating currentWaypointIndex", async () => {
    const route = createRoute({ distance: 300 });
    vi.mocked(client.getDirections).mockResolvedValue({
      data: [
        {
          vehicleId: "v1",
          route,
          eta: 60,
          waypoints: [{ position: [-1.29, 36.82] }, { position: [-1.3, 36.83] }],
          currentWaypointIndex: 0,
        },
      ],
    });

    const { result } = renderHook(() => useDirections(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await vi.mocked(client.getDirections).mock.results[0].value;
    });

    expect(result.current.get("v1")?.currentWaypointIndex).toBe(0);

    // Grab the onWaypointReached handler that the hook registered
    const onWaypointReachedMock = vi.mocked(client.onWaypointReached);
    expect(onWaypointReachedMock).toHaveBeenCalledOnce();
    const handler = onWaypointReachedMock.mock.calls[0][0];

    act(() => {
      handler({ vehicleId: "v1", waypointIndex: 1 });
    });

    expect(result.current.get("v1")?.currentWaypointIndex).toBe(1);
  });

  it("handles route:completed by removing the direction", async () => {
    const route = createRoute({ distance: 200 });
    vi.mocked(client.getDirections).mockResolvedValue({
      data: [{ vehicleId: "v1", route, eta: 45 }],
    });

    const { result } = renderHook(() => useDirections(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await vi.mocked(client.getDirections).mock.results[0].value;
    });

    expect(result.current.size).toBe(1);
    expect(result.current.has("v1")).toBe(true);

    // Grab the onRouteCompleted handler that the hook registered
    const onRouteCompletedMock = vi.mocked(client.onRouteCompleted);
    expect(onRouteCompletedMock).toHaveBeenCalledOnce();
    const handler = onRouteCompletedMock.mock.calls[0][0];

    act(() => {
      handler({ vehicleId: "v1" });
    });

    expect(result.current.size).toBe(0);
    expect(result.current.has("v1")).toBe(false);
  });
});

describe("useDirections eta channel", () => {
  const BREAKDOWN: EtaBreakdown = {
    drivingSeconds: 800,
    nodeDelaySeconds: 60,
    turnSeconds: 40,
    weatherFactor: 0.85,
    learnedDistanceShare: 0.25,
  };

  /** Mounts the hook and returns the registered `eta` handler. */
  async function mountWithDirections(directions: VehicleDirection[]) {
    vi.mocked(client.getDirections).mockResolvedValue({ data: directions });
    let handler: ((updates: VehicleEtaUpdate[]) => void) | undefined;
    vi.mocked(client.onEta).mockImplementation((h) => {
      handler = h;
    });
    const { result } = renderHook(() => useDirections(), { wrapper: createWrapper() });
    await act(async () => {
      await Promise.resolve();
    });
    return { result, fire: (updates: VehicleEtaUpdate[]) => act(() => handler?.(updates)) };
  }

  it("patches the ETA and breakdown without touching the route", async () => {
    const route = createRoute({ distance: 200 });
    const { result, fire } = await mountWithDirections([{ vehicleId: "v1", route, eta: 60 }]);

    fire([{ vehicleId: "v1", eta: 900, etaBreakdown: BREAKDOWN }]);

    expect(result.current.get("v1")?.eta).toBe(900);
    expect(result.current.get("v1")?.etaBreakdown).toEqual(BREAKDOWN);
    // The route object is untouched, not re-created — the steps below it must
    // not re-render just because a number moved.
    expect(result.current.get("v1")?.route).toBe(route);
  });

  it("ignores an update for a vehicle it has no route for", async () => {
    const { result, fire } = await mountWithDirections([
      { vehicleId: "v1", route: createRoute(), eta: 60 },
    ]);

    fire([{ vehicleId: "ghost", eta: 900, etaBreakdown: BREAKDOWN }]);

    expect(result.current.has("ghost")).toBe(false);
    expect(result.current.get("v1")?.eta).toBe(60);
  });

  it("detaches the listener on unmount", () => {
    const { unmount } = renderHook(() => useDirections(), { wrapper: createWrapper() });
    unmount();
    expect(client.offEta).toHaveBeenCalled();
  });
});

describe("useDirections route edges", () => {
  const edges = (id: string) => [{ id }] as unknown as Route["edges"];
  const lean = (vehicleId: string, distance = 5): VehicleDirection => ({
    vehicleId,
    route: createRoute({ distance }),
  });
  const full = (vehicleId: string, edgeId: string, distance = 5): VehicleDirection => ({
    vehicleId,
    route: createRoute({ edges: edges(edgeId), distance }),
  });
  const answers: Record<string, (direction?: VehicleDirection) => Promise<void>> = {};
  const failures: Record<string, (error: string) => Promise<void>> = {};

  async function mount(selected?: string, hovered?: string) {
    vi.mocked(client.getDirections).mockResolvedValue({
      data: [lean("v1"), lean("v2"), lean("v3")],
    });
    vi.mocked(client.getDirection).mockImplementation(
      (id) =>
        new Promise((resolve) => {
          answers[id] = (data) => act(async () => resolve({ data }));
          failures[id] = (error) => act(async () => resolve({ data: undefined, error }));
        })
    );
    const hook = renderHook((props) => useDirections(props), {
      wrapper: createWrapper(),
      initialProps: { selected, hovered } as { selected?: string; hovered?: string },
    });
    await act(async () => {});
    return hook;
  }

  const edgeIds = (directions: DirectionMap, id: string) =>
    directions.get(id)?.route.edges.map((edge) => edge.id);

  it("asks for the list without edges, and for no route while nothing is selected", async () => {
    await mount();
    expect(client.getDirections).toHaveBeenCalledWith({ edges: false });
    expect(client.getDirection).not.toHaveBeenCalled();
  });

  it("loads the selected vehicle's route and lets go of it on deselection", async () => {
    const { result, rerender } = await mount("v1");
    expect(vi.mocked(client.getDirection).mock.calls).toEqual([["v1"]]);
    await answers.v1(full("v1", "e1"));
    expect(edgeIds(result.current, "v1")).toEqual(["e1"]);
    expect(edgeIds(result.current, "v2")).toEqual([]);

    rerender({ selected: "v2" });
    expect(edgeIds(result.current, "v1")).toEqual([]);
    expect(result.current.get("v1")?.route.distance).toBe(5);
    await answers.v2(full("v2", "e2"));
    expect(edgeIds(result.current, "v2")).toEqual(["e2"]);
  });

  it("loads a hovered vehicle's route once the pointer rests on it", async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = await mount();
      rerender({ hovered: "v1" });
      rerender({ hovered: "v2" });
      act(() => void vi.advanceTimersByTime(HOVER_REST_MS));
      expect(vi.mocked(client.getDirection).mock.calls).toEqual([["v2"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a route when a hovered vehicle is selected and the pointer leaves", async () => {
    const { result, rerender } = await mount("v1");
    await answers.v1(full("v1", "e1"));
    rerender({ selected: "v1", hovered: "v1" });
    rerender({ selected: "v1", hovered: undefined });
    expect(edgeIds(result.current, "v1")).toEqual(["e1"]);
    expect(client.getDirection).toHaveBeenCalledTimes(1);
  });

  it("shows the old route until the new one has loaded", async () => {
    const { result } = await mount("v1");
    await answers.v1(full("v1", "e1"));
    const announce = vi.mocked(client.onDirection).mock.calls[0][0];
    act(() => announce(lean("v1", 9)));
    expect(edgeIds(result.current, "v1")).toEqual(["e1"]);
    await answers.v1(full("v1", "e9", 9));
    expect(edgeIds(result.current, "v1")).toEqual(["e9"]);
  });

  it("ignores an answer that a newer route has overtaken", async () => {
    const { result } = await mount("v1");
    const late = answers.v1;
    const announce = vi.mocked(client.onDirection).mock.calls[0][0];
    act(() => announce(lean("v1", 9)));
    await answers.v1(full("v1", "new", 9));
    await late(full("v1", "old"));
    expect(edgeIds(result.current, "v1")).toEqual(["new"]);
  });

  it("does not bring a completed route back", async () => {
    const { result } = await mount("v1");
    act(() => vi.mocked(client.onRouteCompleted).mock.calls[0][0]({ vehicleId: "v1" }));
    await answers.v1(full("v1", "e1"));
    expect(result.current.has("v1")).toBe(false);
  });

  it("swaps the live routes for the recorded ones when a replay starts, and back", async () => {
    const { result } = await mount("v1");
    await answers.v1(full("v1", "live"));
    const status = vi.mocked(client.onReplayStatus).mock.calls[0][0];

    vi.mocked(client.getDirections).mockResolvedValue({ data: [lean("v2")] });
    await act(async () => status({ mode: "replay", file: "a.ndjson", currentTime: 0 }));
    expect([...result.current.keys()]).toEqual(["v2"]);
    await act(async () => status({ mode: "replay", file: "a.ndjson", currentTime: 500 }));
    expect(client.getDirections).toHaveBeenCalledTimes(2);

    vi.mocked(client.getDirections).mockResolvedValue({ data: [lean("v1")] });
    await act(async () => status({ mode: "live" }));
    expect([...result.current.keys()]).toEqual(["v1"]);
    await answers.v1(full("v1", "live"));
    expect(edgeIds(result.current, "v1")).toEqual(["live"]);
  });

  it("lets go of a route that is no longer there, and does not ask again", async () => {
    const { result, rerender } = await mount("v1");
    await answers.v1(undefined);
    expect(result.current.has("v1")).toBe(false);
    rerender({ selected: undefined });
    rerender({ selected: "v1" });
    expect(client.getDirection).toHaveBeenCalledTimes(1);
  });

  it("keeps what it knows when the route cannot be loaded", async () => {
    const { result } = await mount("v1");
    await failures.v1("offline");
    expect(result.current.get("v1")?.route.distance).toBe(5);
    expect(client.getDirection).toHaveBeenCalledTimes(1);
  });
});
