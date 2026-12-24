import { describe, expect, it } from "vitest";
import type { LanePositions } from "../../modules/traffic/LanePositions";
import type { Position, Vehicle } from "../../types";
import { TrafficWorld, type WorldMap } from "../fixtures/trafficWorld";

const M = 1 / 111_320;

/** Where a vehicle is drawn: metres east and north, and its heading. */
interface Drawn {
  x: number;
  y: number;
  heading: number;
  /** The way there since the last step, this point included. */
  way: Array<[x: number, y: number]>;
}

/** A traffic world that also works out where on the road its vehicles are. */
class LaneWorld extends TrafficWorld {
  private readonly lanes = (this.vehicles as unknown as { lanes: LanePositions }).lanes;

  /** Steps through `seconds`, handing over where each vehicle is drawn after every step. */
  drive(seconds: number, each: (drawn: (id: string) => Drawn) => void, stepMs = 500): void {
    this.vehicles.routeManager.onEdgePassed = (vehicle) => this.lanes.passed(vehicle);
    const all = [...this.vehicles.registry.getAll().values()];
    for (const vehicle of all) this.lanes.update(vehicle, 0);
    this.run(
      seconds,
      () => {
        const drawn = new Map(all.map((vehicle) => [vehicle.id, this.drawn(vehicle, stepMs)]));
        each((id) => drawn.get(id) as Drawn);
      },
      stepMs
    );
  }

  private drawn(vehicle: Vehicle, stepMs: number): Drawn {
    const { offset, path } = this.lanes.update(vehicle, stepMs);
    const [lat, lng] = vehicle.position;
    const [x, y] = [lng / M + offset[0], lat / M + offset[1]];
    const way = path.map(([a, b]: Position): [number, number] => [b / M, a / M]);
    return { x, y, heading: vehicle.bearing + offset[2], way: [...way, [x, y]] };
  }
}

const turnBetween = (a: number, b: number) => ((((b - a) % 360) + 540) % 360) - 180;

const STREET: WorldMap = { at: { a: [0, 0], b: [600, 0] }, ways: [[["a", "b"]]] };
const CORNER: WorldMap = {
  at: { a: [0, 0], b: [200, 0], c: [200, 200], d: [200, -200], e: [400, 0] },
  ways: [[["a", "b", "e"]], [["d", "b", "c"]]],
};

describe("where vehicles are drawn", () => {
  it.each([
    ["right", -1],
    ["left", 1],
  ] as const)("keeps the two directions apart where traffic keeps %s", (driveSide, eastbound) => {
    const world = new LaneWorld(STREET, { driveSide });
    world.add("out", ["a", "b"], 100);
    world.add("back", ["b", "a"], 100);
    let closest = Infinity;
    world.drive(40, (drawn) => {
      const [out, back] = [drawn("out"), drawn("back")];
      closest = Math.min(closest, Math.hypot(out.x - back.x, out.y - back.y));
      expect(Math.sign(out.y)).toBe(eastbound);
      expect(Math.sign(back.y)).toBe(-eastbound);
    });
    expect(closest).toBeGreaterThan(3);
    expect(closest).toBeLessThan(20);
  });

  it.each([
    [{ highway: "primary", lanes: "4" }, 3 * 3.75],
    [{ highway: "primary", oneway: "yes" }, 2 * 2],
    [{ highway: "tertiary", width: "9", lanes: "2" }, 2 * 2],
    [{ highway: "tertiary", oneway: "yes", lanes: "1" }, 0],
  ])("drives in the middle of the lane that is painted on %o", (tags, twice) => {
    const world = new LaneWorld({ ...STREET, ways: [[["a", "b"], tags]] });
    world.add("car", ["a", "b"], 50);
    // It set off from the kerb.
    world.drive(10, () => {});
    world.drive(10, (drawn) => expect(drawn("car").y).toBeCloseTo(-twice / 2, 1));
  });

  it("keeps lanes apart, and drifts from one to the other", () => {
    const world = new LaneWorld({
      ...STREET,
      ways: [[["a", "b"], { highway: "primary", oneway: "yes", lanes: "3" }]],
    });
    const cars = ["1", "2", "3", "4", "5", "6"];
    cars.forEach((id, i) => world.add(id, ["a", "b"], 60 - 9 * i));
    const last = new Map<string, Drawn>();
    const seen = new Set<number>();
    world.drive(25, (drawn) => {
      for (const id of cars) {
        const now = drawn(id);
        const before = last.get(id);
        if (now.x < 560) seen.add(Math.round(now.y));
        if (before) {
          const driven = now.x - before.x;
          expect(Math.abs(now.y - before.y)).toBeLessThanOrEqual(0.15 * driven + 0.4);
        }
        last.set(id, now);
      }
    });
    expect(Math.max(...seen) - Math.min(...seen)).toBeGreaterThan(3);
  });

  it.each([
    ["left", "c"],
    ["right", "d"],
    ["back", "a"],
  ])("takes a turn %s in one bend, without a hop", (_name, to) => {
    const world = new LaneWorld(CORNER);
    world.add("car", ["a", "b", to], 120);
    let last: Drawn | undefined;
    let turned = 0;
    world.drive(
      60,
      (drawn) => {
        const now = drawn("car");
        if (last) {
          let [x, y] = [last.x, last.y];
          let length = 0;
          for (const [nextX, nextY] of now.way) {
            length += Math.hypot(nextX - x, nextY - y);
            [x, y] = [nextX, nextY];
          }
          // 50 km/h, and a little for the outside of the bend.
          expect(length).toBeLessThan(5);
          // Its heading is the way it goes, so nothing slides sideways or backwards.
          const direct = Math.hypot(now.x - last.x, now.y - last.y);
          if (direct > 1) {
            const course = (Math.atan2(now.x - last.x, now.y - last.y) * 180) / Math.PI;
            expect(Math.abs(turnBetween(course, last.heading))).toBeLessThan(60);
            expect(Math.abs(turnBetween(course, now.heading))).toBeLessThan(60);
          }
          turned += turnBetween(last.heading, now.heading);
        }
        last = now;
      },
      250
    );
    const expected = { c: 90, d: 90, a: 180 }[to] as number;
    expect(Math.abs(turned)).toBeGreaterThan(expected - 15);
    expect(Math.abs(turned)).toBeLessThan(expected + 15);
  });

  it("stops short of those that stand at the same destination", () => {
    const world = new LaneWorld(STREET);
    const cars = ["1", "2", "3", "4"];
    cars.forEach((id, i) => world.add(id, ["a", "b"], 400 - 20 * i));
    const last = new Map<string, number>();
    const arrived = new Set<string>();
    let least = Infinity;
    let waiting = 0;
    world.drive(60, (drawn) => {
      const standing = cars.filter((id) => world.vehicles.registry.get(id)?.dwellUntil);
      waiting = Math.max(waiting, standing.length);
      for (const id of standing) {
        for (const other of standing) {
          if (id < other) least = Math.min(least, Math.abs(drawn(id).x - drawn(other).x));
        }
      }
      for (const id of cars) {
        if (standing.includes(id)) arrived.add(id);
        // It turns round to leave.
        else if (arrived.has(id)) continue;
        // Nobody backs into a space.
        expect(drawn(id).x).toBeGreaterThanOrEqual((last.get(id) ?? 0) - 0.1);
        last.set(id, drawn(id).x);
      }
    });
    expect(waiting).toBeGreaterThan(1);
    expect(least).toBeGreaterThan(4.5);
  });

  it("waits before the road it is to cross, not in the middle of it", () => {
    const world = new LaneWorld({ ...CORNER, tags: { b: { highway: "stop" } } });
    const car = world.add("car", ["a", "b", "e"], 100);
    let stopped = false;
    world.drive(30, (drawn) => {
      if (car.currentEdge.end !== world.edge("a", "b").end || car.speed > 0.1) return;
      if (world.left("car") > 3) return;
      stopped = true;
      // Half the car's length, and half the width of the road ahead.
      expect(drawn("car").x + 2.25).toBeLessThan(200 - 4.5);
    });
    expect(stopped).toBe(true);
  });

  it("pulls over to the kerb at its destination", () => {
    const world = new LaneWorld(STREET);
    world.add("car", ["a", "b"], 400);
    const car = world.vehicles.registry.get("car") as Vehicle;
    let parked: Drawn | undefined;
    world.drive(60, (drawn) => {
      if (car.dwellUntil !== undefined) parked ??= drawn("car");
    });
    // Half over the edge of a road of 7 m.
    expect((parked as Drawn).y).toBeCloseTo(-3.8, 1);
    expect((parked as Drawn).x).toBeLessThan(600);
  });

  it("knows nothing of the way to a place a vehicle was put", () => {
    const world = new LaneWorld(CORNER);
    world.add("car", ["a", "b", "c"], 150);
    world.drive(3, () => {});
    world.put("car", ["e", "b", "a"], 50);
    world.drive(0.5, (drawn) => expect(drawn("car").way).toHaveLength(1));
  });
});
