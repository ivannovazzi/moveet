import { describe, expect, it } from "vitest";
import type { Vehicle } from "../types";
import { TrafficWorld, type WorldMap } from "./fixtures/trafficWorld";

/** A block with a short way round it and a long one. */
const BLOCK: WorldMap = {
  at: { a: [0, 0], b: [300, 0], c: [600, 0], d: [300, 400], e: [600, 400] },
  ways: [[["a", "b", "c"]], [["b", "d", "e", "c"]]],
};

function trip(world: TrafficWorld, reason: "random" | "reroute", ...names: string[]) {
  const manager = world.vehicles.routeManager as unknown as {
    setRouteFor(id: string, route: unknown): void;
    emit(event: string, data: unknown): void;
  };
  const route = world.route(...names);
  manager.setRouteFor("v", route);
  (world.vehicles.registry.get("v") as Vehicle).edgeIndex = -1;
  manager.emit("direction", { vehicleId: "v", route, reason });
}

const efficiency = (world: TrafficWorld) =>
  world.vehicles.analytics.getSummary().avgRouteEfficiency;

describe("route efficiency of a drive", () => {
  it("is 1 for a trip driven as planned, the rest of the first road included", () => {
    const world = new TrafficWorld(BLOCK);
    world.add("v", ["a", "b"], 100);
    world.run(1);
    trip(world, "random", "b", "c");
    world.run(20);
    expect(efficiency(world)).toBeNull();
    world.run(100);
    expect(efficiency(world)).toBeCloseTo(1, 2);
  });

  it("drops with the detour a closed road forces", () => {
    const world = new TrafficWorld(BLOCK);
    world.add("v", ["a", "b"], 100);
    world.run(1);
    trip(world, "random", "b", "c");
    world.run(5);
    trip(world, "reroute", "b", "d", "e", "c");
    world.run(300);
    // 500 m planned, 1300 m driven.
    expect(efficiency(world)).toBeCloseTo(500 / 1300, 2);
  });
});
