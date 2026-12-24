import { afterEach, describe, expect, it, vi } from "vitest";
import { TrafficWorld, type Way, type WorldMap } from "../fixtures/trafficWorld";
import type { TrafficManager } from "../../modules/TrafficManager";
import type { Vehicle } from "../../types";

vi.mock("../../utils/logger", async (original) => {
  const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { ...(await original<object>()), default: quiet, createLogger: () => quiet };
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Points `step` metres apart along the x axis: p0, p1, ... */
function straight(count: number, step: number): { at: WorldMap["at"]; names: string[] } {
  const names = Array.from({ length: count }, (_, i) => `p${i}`);
  return { at: Object.fromEntries(names.map((n, i) => [n, [i * step, 0]])), names };
}

/** A 600 m road to a signal at `x` and 600 m beyond, crossed by a street. */
const SIGNAL: WorldMap = {
  at: { w: [-600, 0], x: [0, 0], e: [600, 0], n: [0, 200], s: [0, -200] },
  ways: [[["w", "x", "e"], { highway: "primary" }], [["n", "x", "s"]]],
  tags: { x: { highway: "traffic_signals" } },
};
const THROUGH = ["w", "x", "e"];

/** Seconds of simulated time at which each vehicle got onto `edgeId`. */
function arrivals(world: TrafficWorld, edgeId: string): Map<string, number> {
  const seen = new Map<string, number>();
  world.vehicles.engine.addSystem({
    name: "arrivals",
    afterVehicles: () => {
      for (const v of world.vehicles.registry.getAll().values()) {
        if (v.currentEdge.id === edgeId && !seen.has(v.id)) {
          seen.set(v.id, world.vehicles.clock.timeline() / 1000);
        }
      }
    },
  });
  return seen;
}

function colorFor(world: TrafficWorld, edgeId: string): string {
  const [signal] = world.vehicles.getSignals().signals;
  const approach = signal.approaches.find((a) => a.edgeId === edgeId);
  return signal.state[approach?.phase as number];
}

/** Runs until the signal has just turned `color` for the edge. */
function waitFor(world: TrafficWorld, edgeId: string, color: string): void {
  const isIt = () => colorFor(world, edgeId) === color;
  while (isIt()) world.run(1);
  while (!isIt()) world.run(1);
}

describe("signals", () => {
  it("stops a vehicle at the line for red and lets it go at green", () => {
    const world = new TrafficWorld(SIGNAL);
    const approach = world.edge("w", "x");
    waitFor(world, approach.id, "R");
    const vehicle = world.add("a", THROUGH, 500);
    let speed = Infinity;
    let left = Infinity;
    while (colorFor(world, approach.id) === "R") {
      expect(vehicle.currentEdge.id).toBe(approach.id);
      speed = vehicle.speed;
      left = world.left("a");
      world.run(1);
    }
    expect(speed).toBe(0);
    expect(left).toBeLessThan(1);
    world.run(10);
    expect(vehicle.currentEdge.id).toBe(world.edge("x", "e").id);
  });

  it("is run by nobody, whenever they arrive", () => {
    const world = new TrafficWorld(SIGNAL);
    const [into, out] = [world.edge("w", "x"), world.edge("x", "e")];
    const crossed = arrivals(world, out.id);
    let ran = 0;
    let redFor = 0;
    for (let i = 0; i < 90; i++) {
      world.add(`v${i}`, THROUGH, 10);
      world.run(7, () => {
        const now = world.vehicles.clock.timeline() / 1000;
        redFor = colorFor(world, into.id) === "R" ? redFor + 1 : 0;
        // One that could no longer stop may still be in the junction as it turns red.
        if (redFor > 1 && [...crossed.values()].includes(now)) ran++;
      });
      // Nobody waits for them at the end of the road.
      for (const id of crossed.keys()) world.remove(id);
    }
    expect(crossed.size).toBeGreaterThan(70);
    expect(ran).toBe(0);
  });

  it("discharges a queue at a realistic saturation flow", () => {
    const world = new TrafficWorld(SIGNAL);
    const into = world.edge("w", "x");
    waitFor(world, into.id, "R");
    for (let i = 0; i < 14; i++) world.add(`q${i}`, THROUGH, 590 - i * 7);
    world.run(1);
    expect(world.vehicles.getTrafficStats().maxQueue).toBeGreaterThan(8);
    const crossed = arrivals(world, world.edge("x", "e").id);
    waitFor(world, into.id, "G");
    world.run(40);
    const times = [...crossed.values()].sort((a, b) => a - b);
    expect(times.length).toBeGreaterThanOrEqual(12);
    // Without the first few, which are still getting up to speed.
    const headway = (times[11] - times[3]) / 8;
    // 1.7 to 2.4 s apart is 1500 to 2100 vehicles an hour and lane.
    expect(headway).toBeGreaterThanOrEqual(1.7);
    expect(headway).toBeLessThanOrEqual(2.4);
  });

  it("counts stops, the time lost and the longest queue", () => {
    const world = new TrafficWorld(SIGNAL);
    const into = world.edge("w", "x");
    waitFor(world, into.id, "R");
    for (let i = 0; i < 5; i++) world.add(`q${i}`, THROUGH, 400 - i * 10);
    waitFor(world, into.id, "G");
    const signal = world.vehicles.getSignals().signals[0];
    expect(signal.approaches.find((a) => a.edgeId === into.id)?.maxQueue).toBe(5);
    world.run(60);
    const stats = world.vehicles.getTrafficStats();
    expect(stats).toMatchObject({ model: "realistic", signalStops: 5, maxQueue: 5 });
    expect(stats.stops).toBeGreaterThanOrEqual(5);
    expect(stats.signalDelaySeconds).toBeGreaterThan(5 * 10);
    expect(stats.longestQueues).toEqual([{ signalId: signal.id, edgeId: into.id, maxQueue: 5 }]);
  });
});

describe("car following", () => {
  it("keeps behind a slower vehicle across edges, without touching or passing it", () => {
    // 10 m pieces, as OSM draws a curve: the leader is never on the same one.
    const { at, names } = straight(150, 10);
    const world = new TrafficWorld({ at, ways: [[names, { maxspeed: "80", highway: "primary" }]] });
    const bus = world.add("bus", names.slice(6), 0, "bus");
    const car = world.add("car", names, 0);
    const place = (v: Vehicle) => {
      const [, lon] = v.position;
      return lon * 111_195;
    };
    let closest = Infinity;
    world.run(100, () => {
      if (bus.dwellUntil) return;
      closest = Math.min(closest, place(bus) - 12 - place(car));
    });
    expect(closest).toBeGreaterThan(0.5);
    // It did catch up.
    expect(closest).toBeLessThan(25);
  });

  it("follows over edges far shorter than a step", () => {
    const { at, names } = straight(900, 0.8);
    const world = new TrafficWorld({ at, ways: [[names]] });
    for (let i = 0; i < 6; i++) world.add(`v${i}`, names.slice(60 - i * 10));
    world.run(40, () => expect(world.smallestGap()).toBeGreaterThan(0));
    const order = [...world.vehicles.registry.getAll().values()].map((v) => v.position[1]);
    expect([...order].sort((a, b) => b - a)).toEqual(order);
    expect(order[0] * 111_195).toBeGreaterThan(300);
  });

  it("overtakes only where there is a second lane", () => {
    const { at, names } = straight(9, 200);
    const passed = (lanes: string) => {
      const world = new TrafficWorld({
        at,
        ways: [[names, { oneway: "yes", lanes, maxspeed: "80", highway: "primary" }]],
      });
      const bus = world.add("bus", names, 80, "bus");
      const car = world.add("car", names, 20);
      world.run(90, () => expect(world.smallestGap()).toBeGreaterThan(0));
      return car.position[1] > bus.position[1];
    };
    expect(passed("1")).toBe(false);
    expect(passed("2")).toBe(true);
  });

  it("merges two roads into one lane without overlaps", () => {
    const world = new TrafficWorld({
      at: { a: [-200, 60], b: [-200, -60], m: [0, 0], e: [600, 0] },
      ways: [[["a", "m"]], [["b", "m"]], [["m", "e"]]],
    });
    for (let i = 0; i < 12; i++) {
      world.add(`v${i}`, [i % 2 ? "a" : "b", "m", "e"], 180 - i * 10);
    }
    const through = arrivals(world, world.edge("m", "e").id);
    world.run(60, () => expect(world.smallestGap()).toBeGreaterThan(0));
    expect(through.size).toBe(12);
  });

  it("does not depend on the length of a step", () => {
    const run = (stepMs: number) => {
      const world = new TrafficWorld(SIGNAL);
      const crossed = arrivals(world, world.edge("x", "e").id);
      waitFor(world, world.edge("w", "x").id, "R");
      for (let i = 0; i < 6; i++) world.add(`v${i}`, THROUGH, 400 - i * 20);
      world.run(120, undefined, stepMs);
      return [...crossed.values()].reduce((sum, t) => sum + t, 0) / crossed.size;
    };
    expect(Math.abs(run(100) - run(1000))).toBeLessThan(2.5);
  });
});

describe("queues", () => {
  it("spill back over the edges before the stop line", () => {
    const { at, names } = straight(21, 10);
    const world = new TrafficWorld({
      at: { ...at, n: [200, 100], s: [200, -100], e: [400, 0] },
      ways: [
        [[...names, "e"], { highway: "primary" }],
        [["n", "p20", "s"], { highway: "primary" }],
      ],
      tags: { p20: { highway: "traffic_signals" } },
    });
    const last = world.edge("p19", "p20");
    waitFor(world, last.id, "R");
    for (let i = 0; i < 10; i++) world.add(`v${i}`, [...names.slice(18 - i), "e"], 1);
    waitFor(world, last.id, "G");
    const edges = new Set(
      [...world.vehicles.registry.getAll().values()].map((v) => v.currentEdge.id)
    );
    expect(world.vehicles.getTrafficStats().maxQueue).toBe(10);
    expect(edges.size).toBeGreaterThan(5);
    expect(world.smallestGap()).toBeGreaterThan(0);
  });

  it("that block each other in a circle are resolved, and stay resolved", () => {
    // A one-way ring that everybody goes round twice, with a full street at
    // each corner: whoever makes room for the ring loses it to the next in line.
    const corners = ["a", "b", "c", "d"];
    const world = new TrafficWorld({
      at: {
        a: [0, 0],
        b: [30, 0],
        c: [30, 30],
        d: [0, 30],
        "from-a": [-200, 0],
        "from-b": [30, -200],
        "from-c": [230, 30],
        "from-d": [0, 230],
      },
      ways: [
        [["a", "b", "c", "d", "a"], { oneway: "yes" }],
        ...corners.map((c): Way => [[`from-${c}`, c], { oneway: "yes" }]),
      ],
    });
    corners.forEach((corner, side) => {
      const round = Array.from({ length: 9 }, (_, i) => corners[(side + i) % 4]);
      for (let i = 0; i < 12; i++) {
        world.add(`${corner}${i}`, [`from-${corner}`, ...round], 190 - i * 12);
      }
    });
    let arrived = 0;
    world.run(1200, () => {
      expect(world.smallestGap()).toBeGreaterThan(0);
      for (const { id, dwellUntil } of [...world.vehicles.registry.getAll().values()]) {
        if (!dwellUntil) continue;
        arrived++;
        world.remove(id);
      }
    });
    expect(world.vehicles.getTrafficStats().gridlocksResolved).toBeGreaterThan(0);
    expect(arrived).toBe(48);
  });

  it("do not form behind vehicles that are off the road", () => {
    const { at, names } = straight(9, 100);
    const world = new TrafficWorld({ at, ways: [[names, { highway: "primary", maxspeed: "80" }]] });
    const dwelling = world.add("dwelling", names.slice(1, 3), 50);
    const parked = world.add("parked", names, 50);
    world.vehicles.conditions.add({ id: "p", target: { vehicleIds: ["parked"] }, park: {} });
    world.run(12);
    expect(dwelling.dwellUntil).toBeDefined();
    expect(dwelling.speed).toBe(0);
    const car = world.add("car", names, 0);
    world.run(35);
    expect(dwelling.dwellUntil).toBeDefined();
    expect(car.position[1]).toBeGreaterThan(dwelling.position[1]);
    expect(car.position[1]).toBeGreaterThan(parked.position[1]);
    // It carries on from where it stood.
    world.vehicles.conditions.remove("p");
    world.run(20);
    expect(parked.speed).toBeGreaterThan(20);
  });

  it("let a vehicle in from the kerb in the end", () => {
    const world = new TrafficWorld(SIGNAL);
    // A stream with gaps too short to join.
    for (let i = 0; i < 30; i++) world.add(`s${i}`, THROUGH, 300 - i * 10);
    world.run(1);
    const joiner = world.add("joiner", THROUGH, 150);
    const at = joiner.position[1];
    world.run(120, () => expect(world.smallestGap()).toBeGreaterThan(0));
    expect(joiner.position[1]).toBeGreaterThan(at);
  });
});

describe("a leader that disappears", () => {
  function pair() {
    const { at, names } = straight(9, 200);
    const world = new TrafficWorld({ at, ways: [[names, { highway: "primary", maxspeed: "80" }]] });
    world.add("bus", names, 40, "bus");
    const car = world.add("car", names, 10);
    world.run(15);
    expect(car.speed).toBeLessThan(35);
    return { world, car, names };
  }

  it("by relocation leaves the road free, and is met at its new place", () => {
    const { world, car, names } = pair();
    world.put("bus", names.slice(5), 0);
    world.run(10);
    expect(car.speed).toBeGreaterThan(36);
    world.run(60, () => expect(world.smallestGap()).toBeGreaterThan(0));
  });

  it("by removal leaves the road free", () => {
    const { world, car } = pair();
    world.remove("bus");
    world.run(10);
    expect(car.speed).toBeGreaterThan(36);
  });

  it("by a reset leaves nothing behind", async () => {
    const { world } = pair();
    await world.vehicles.reset();
    expect([...world.flow.occupiedLanes()]).toEqual([]);
    expect(world.vehicles.getTrafficStats()).toMatchObject({ stops: 0, signalDelaySeconds: 0 });
  });
});

describe("signs, turns and incidents", () => {
  /** A side street from the south that meets a main road, signed 5 m before it. */
  const side = (sign: string): WorldMap => ({
    at: { w: [-300, 0], x: [0, 0], e: [300, 0], sign: [0, -5], s: [0, -200] },
    ways: [[["w", "x", "e"], { highway: "primary" }], [["s", "sign", "x"]]],
    tags: { sign: { highway: sign } },
  });
  const OUT = ["s", "sign", "x", "e"];

  it("comes to a full stop at a stop sign, then goes", () => {
    const world = new TrafficWorld(side("stop"));
    const vehicle = world.add("a", OUT, 100);
    let stood = 0;
    world.run(40, () => {
      if (vehicle.speed < 0.1 && vehicle.currentEdge.id === world.edge("s", "sign").id) stood++;
    });
    expect(stood).toBeGreaterThanOrEqual(2);
    expect(stood).toBeLessThan(8);
    expect(vehicle.currentEdge.id).toBe(world.edge("x", "e").id);
  });

  it("slows at a give-way sign, and stops only for traffic", () => {
    const slowest = (traffic: boolean) => {
      const world = new TrafficWorld(side("give_way"));
      const vehicle = world.add("a", OUT, 100);
      if (traffic) for (let i = 0; i < 12; i++) world.add(`t${i}`, ["w", "x", "e"], 230 - i * 18);
      world.run(1);
      let min = Infinity;
      world.run(30, () => {
        if (vehicle.currentEdge.id === world.edge("s", "sign").id) {
          min = Math.min(min, vehicle.speed);
        }
      });
      return min;
    };
    expect(slowest(false)).toBeGreaterThan(5);
    expect(slowest(true)).toBeLessThan(1);
  });

  it("lets the traffic on a roundabout go first", () => {
    const world = new TrafficWorld({
      at: { n: [0, 20], w: [-20, 0], s: [0, -20], e: [20, 0], in: [-200, 0], out: [200, 0] },
      ways: [
        [["n", "w", "s", "e", "n"], { junction: "roundabout" }],
        [["in", "w"]],
        [["e", "out"]],
      ],
    });
    expect(world.edge("in", "w").control).toBe("give_way");
    expect(world.edge("out", "e").control).toBe("give_way");
    expect(world.edge("n", "w").control).toBeUndefined();
  });

  it("takes a corner slowly and a U-turn after a stop", () => {
    const world = new TrafficWorld({
      at: { w: [-300, 0], x: [0, 0], n: [0, 300] },
      ways: [[["w", "x"]], [["x", "n"]]],
    });
    const corner = world.add("corner", ["w", "x", "n"], 100);
    let fastest = 0;
    let before = corner.currentEdge.id;
    world.run(40, () => {
      if (corner.currentEdge.id !== before) fastest = Math.max(fastest, corner.speed);
      before = corner.currentEdge.id;
    });
    expect(fastest).toBeGreaterThan(10);
    expect(fastest).toBeLessThan(30);

    const turning = world.add("turning", ["w", "x", "w"], 200);
    let standing = 0;
    world.run(45, () => {
      if (turning.speed < 0.1) standing++;
    });
    expect(standing).toBeGreaterThanOrEqual(13);
    expect(turning.currentEdge.id).toBe(world.edge("x", "w").id);
  });

  it("slows down for an accident ahead and speeds up after it", () => {
    const { at, names } = straight(5, 100);
    const world = new TrafficWorld({ at, ways: [[names]] });
    const [, blocked] = world.route(...names).edges;
    world.network.setIncidentEdges(new Map([[blocked.id, 0.2]]));
    const vehicle = world.add("a", names, 0);
    const speeds: number[] = [];
    let after = 0;
    world.run(90, () => {
      if (vehicle.currentEdge.id === blocked.id) speeds.push(vehicle.speed);
      else if (speeds.length > 0) after = Math.max(after, vehicle.speed);
    });
    expect(speeds.length).toBeGreaterThan(5);
    expect(Math.max(...speeds)).toBeLessThan(15);
    expect(after).toBeGreaterThan(20);
  });

  it.each(["realistic", "simple"] as const)(
    "waits before a closed road and goes on when it opens (%s traffic)",
    (trafficModel) => {
      const { at, names } = straight(5, 100);
      const world = new TrafficWorld({ at, ways: [[names]] }, { config: { trafficModel } });
      const [first, closed] = world.route(...names).edges;
      world.network.setIncidentEdges(new Map([[closed.id, 0]]));
      const vehicle = world.add("a", names, 0);
      world.run(120, () => expect(vehicle.currentEdge.id).toBe(first.id));
      expect(vehicle.speed).toBe(0);
      expect(world.left("a")).toBeLessThan(10);

      world.network.clearIncidentEdges();
      world.run(30);
      expect(vehicle.currentEdge.id).not.toBe(first.id);
    }
  );

  it.each(["realistic", "simple"] as const)(
    "lets a vehicle already on a closed road drive out slowly (%s traffic)",
    (trafficModel) => {
      const { at, names } = straight(5, 100);
      const world = new TrafficWorld({ at, ways: [[names]] }, { config: { trafficModel } });
      const [, closed] = world.route(...names).edges;
      const vehicle = world.add("a", names.slice(1), 50);
      world.network.setIncidentEdges(new Map([[closed.id, 0]]));
      const speeds: number[] = [];
      world.run(120, () => {
        if (vehicle.currentEdge.id === closed.id) speeds.push(vehicle.speed);
      });
      expect(speeds.length).toBeGreaterThan(5);
      expect(Math.max(...speeds.slice(5))).toBeLessThan(15);
      expect(vehicle.currentEdge.id).not.toBe(closed.id);
    }
  );
});

describe("switching the model", () => {
  it("takes effect on moving vehicles, both ways", () => {
    const world = new TrafficWorld(SIGNAL);
    const vehicle = world.add("a", THROUGH, 0);
    world.run(5);
    world.vehicles.setOptions({ trafficModel: "simple" });
    expect(world.vehicles.trafficModel).toBe("simple");
    expect(world.vehicles.getSignals().signals).toEqual([]);
    world.run(5);
    expect([...world.flow.occupiedLanes()]).toEqual([]);
    world.vehicles.setOptions({ trafficModel: "realistic" });
    world.run(5);
    expect([...world.flow.occupiedLanes()]).toHaveLength(1);
    expect(vehicle.speed).toBeGreaterThan(0);
  });

  it("reprices the ETA of a route under way", () => {
    const world = new TrafficWorld(SIGNAL);
    const vehicle = world.add("a", THROUGH, 0);
    const eta = () => world.vehicles.routeManager.etaSecondsFor(vehicle) as number;
    const realistic = eta();
    world.vehicles.setOptions({ trafficModel: "simple" });
    expect(eta()).not.toBeCloseTo(realistic, 1);
    world.vehicles.setOptions({ trafficModel: "realistic" });
    expect(eta()).toBeCloseTo(realistic, 6);
  });
});

describe("a vehicle spawned mid-run", () => {
  it("counts as traffic on the road it appears on", () => {
    const { at, names } = straight(3, 100);
    const world = new TrafficWorld({ at, ways: [[names]] }, { config: { trafficModel: "simple" } });
    world.vehicles.spawnVehicle("a", "a", "car");
    const { currentEdge } = world.vehicles.registry.get("a") as Vehicle;
    const { traffic } = world.vehicles as unknown as {
      traffic: TrafficManager;
    };
    const factor = traffic.getCongestionFactor(currentEdge.id, currentEdge.distance);
    expect(factor).toBeLessThan(1);
  });
});

describe("time spent in a queue", () => {
  it("is active time without distance; dwelling and parked is idle", () => {
    const world = new TrafficWorld(SIGNAL);
    const into = world.edge("w", "x");
    waitFor(world, into.id, "R");
    world.add("queued", THROUGH, 599);
    world.add("dwelling", ["w", "x"], 500).dwellUntil = Number.MAX_SAFE_INTEGER;
    world.add("parked", THROUGH, 300);
    world.vehicles.conditions.add({ id: "p", target: { vehicleIds: ["parked"] }, park: {} });
    world.run(10);
    expect(colorFor(world, into.id)).toBe("R");
    const { analytics } = world.vehicles;
    const queued = analytics.getStats("queued");
    expect(queued).toMatchObject({ idleTime: 0, activeTime: 10 });
    expect(queued?.distanceTraveled).toBeLessThan(0.001);
    expect(analytics.getSummary().activeVehicles).toBe(1);
    for (const id of ["dwelling", "parked"]) {
      expect(analytics.getStats(id)).toMatchObject({ activeTime: 0, idleTime: 10 });
    }
  });
});
