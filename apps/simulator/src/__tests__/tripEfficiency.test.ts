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
  it("is nearly 1 on an empty road, the rest of the first road included", () => {
    const world = new TrafficWorld(BLOCK);
    world.add("v", ["a", "b"], 100);
    world.run(1);
    trip(world, "random", "b", "c");
    world.run(20);
    expect(efficiency(world)).toBeNull();
    world.run(100);
    // It has to get up to speed first.
    expect(efficiency(world)).toBeCloseTo(0.93, 2);
  });

  it("drops with the time a red light costs", () => {
    const world = new TrafficWorld({ ...BLOCK, tags: { b: { highway: "traffic_signals" } } });
    const vehicle = world.add("v", ["a", "b"], 100);
    world.run(15);
    world.put("v", ["a", "b"], 100);
    trip(world, "random", "b", "c");
    let waited = 0;
    world.run(200, () => {
      if (vehicle.speed < 1 && efficiency(world) === null) waited++;
    });
    expect(waited).toBeGreaterThan(20);
    expect(efficiency(world)).toBeLessThan(0.7);
  });

  it("drops with the detour a closed road forces", () => {
    const world = new TrafficWorld(BLOCK);
    world.add("v", ["a", "b"], 100);
    world.run(1);
    trip(world, "random", "b", "c");
    world.run(5);
    trip(world, "reroute", "b", "d", "e", "c");
    world.run(300);
    // 500 m planned, 1300 m driven, with four corners to slow down for.
    expect(efficiency(world)).toBeLessThan(500 / 1300);
    expect(efficiency(world)).toBeGreaterThan(0.9 * (500 / 1300));
  });
});
