import { VEHICLE_LENGTH_M } from "@moveet/shared-types";
import { describe, expect, it, vi } from "vitest";
import type { StartPoint, Vehicle, VehicleType } from "../../types";
import { TrafficWorld, type WorldMap } from "../fixtures/trafficWorld";

const M = 1 / 111_195;
const TYPES: VehicleType[] = ["car", "bus", "motorcycle", "truck", "ambulance"];
const TOWN: WorldMap = {
  at: { a: [0, 0], b: [200, 0], c: [200, 200], d: [200, -200], e: [400, 0] },
  ways: [[["a", "b", "e"]], [["d", "b", "c"]]],
};

/** Starts `count` vehicles at one point of the town. */
function start(count: number, startPoint: Partial<StartPoint> = {}): TrafficWorld {
  const startPoints = JSON.stringify([{ all: true, position: [0, 200 * M], ...startPoint }]);
  const world = new TrafficWorld(TOWN, { config: { startPoints } });
  for (let i = 0; i < count; i++) {
    world.vehicles.spawnVehicle(`${i}`, `${i}`, TYPES[i % TYPES.length]);
  }
  return world;
}

const all = (world: TrafficWorld): Vehicle[] => [...world.vehicles.registry.getAll().values()];

/** Four points along the middle of each vehicle as it is drawn, in metres. */
function bodies(world: TrafficWorld): Array<Array<[number, number]>> {
  return world.vehicles
    .getVehicles({ lanes: true })
    .map(({ position, heading, laneOffset, type }) => {
      const [east, north, turn] = laneOffset ?? [0, 0, 0];
      const angle = ((heading + turn) * Math.PI) / 180;
      const reach = VEHICLE_LENGTH_M[type] / 2 - 0.9;
      return [-1, -1 / 3, 1 / 3, 1].map((k) => [
        position[1] / M + east + k * reach * Math.sin(angle),
        position[0] / M + north + k * reach * Math.cos(angle),
      ]);
    });
}

/** Smallest distance between two vehicles' middle lines. */
function closest(world: TrafficWorld): number {
  const vehicles = bodies(world);
  let least = Infinity;
  vehicles.forEach((one, i) => {
    for (const other of vehicles.slice(i + 1)) {
      for (const [x0, y0] of one) {
        for (const [x1, y1] of other) least = Math.min(least, Math.hypot(x1 - x0, y1 - y0));
      }
    }
  });
  return least;
}

describe("vehicles that start at one point", () => {
  it("line up at the kerb, none on top of another", () => {
    const world = start(60);
    expect(closest(world)).toBeGreaterThan(2);
    // The first one gets the point itself, and nobody stands further away than it takes.
    expect(all(world)[0].position[1]).toBeCloseTo(200 * M, 6);
    for (const { position, currentEdge, progress } of all(world)) {
      expect(progress * currentEdge.distance * 1000).toBeLessThanOrEqual(195);
      const away = Math.hypot(position[0] / M, position[1] / M - 200);
      expect(away).toBeLessThan(140);
    }
  });

  it("stand in the same places every time", () => {
    const places = () => all(start(40)).map(({ position }) => position);
    expect(places()).toEqual(places());
  });

  it("stand on roads that lead the way they are to head", () => {
    const world = start(20, { heading: 90 });
    expect(closest(world)).toBeGreaterThan(2);
    for (const { bearing } of all(world)) expect(bearing).toBeCloseTo(90, 0);
  });

  it("make room for one that is moved there later", () => {
    const world = start(10);
    world.vehicles.relocate("3", { position: [0, 200 * M] });
    world.vehicles.spawnVehicle("late", "late", "truck");
    expect(closest(world)).toBeGreaterThan(2);
  });
  it("are placed in one search outward, however many there are", () => {
    const world = start(0);
    const roadsFrom = vi.spyOn(world.network, "getRoadsToStartOn");
    for (let i = 0; i < 60; i++) world.vehicles.spawnVehicle(`${i}`, `${i}`, "car");
    // One look per vehicle at the point it is to start from, and a few for the search.
    expect(roadsFrom.mock.calls.length).toBeLessThan(60 + 20);

    roadsFrom.mockClear();
    for (let i = 0; i < 60; i++) world.vehicles.relocate(`${i}`, { position: [0, 200 * M] });
    expect(roadsFrom.mock.calls.length).toBeLessThan(60 + 20);
    expect(closest(world)).toBeGreaterThan(2);
  });

  it("get the places of those that have driven off", () => {
    const world = start(3);
    const [first] = all(world);
    const place = [...first.position];
    world.run(60);
    expect(first.position).not.toEqual(place);
    world.vehicles.spawnVehicle("late", "late", "car");
    expect(world.vehicles.registry.get("late")?.position).toEqual(place);
  });
});
