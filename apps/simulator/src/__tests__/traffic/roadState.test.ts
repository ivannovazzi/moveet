import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrafficLevel, TrafficRoad } from "@moveet/shared-types";
import { RoadState } from "../../modules/traffic/RoadState";
import { cutIntoStretches, type RoadStretches } from "../../modules/traffic/roadStretches";
import type { Edge, Vehicle } from "../../types";
import { TrafficWorld, type WorldMap } from "../fixtures/trafficWorld";

vi.mock("../../utils/logger", async (original) => {
  const quiet = {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  };
  return {
    ...(await original<object>()),
    default: quiet,
    createLogger: () => quiet,
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

const COUNT = 31;
const names = Array.from({ length: COUNT }, (_, i) => `p${i}`);
/** 3 km of a primary road with a point every 100 m, and a small street off its middle. */
const ROAD: WorldMap = {
  at: {
    ...Object.fromEntries(names.map((name, i) => [name, [i * 100, 0]])),
    side: [1500, 600],
  },
  ways: [
    [names.slice(0, 16), { highway: "primary", name: "Long Road" }],
    [names.slice(15), { highway: "primary", name: "Long Road" }],
    [["p15", "side"], { highway: "residential" }],
  ],
};
const SIDE = 2;

function cut(world: TrafficWorld): RoadStretches {
  const cutting = cutIntoStretches(world.network);
  for (;;) {
    const { done, value } = cutting.next();
    if (done) return value;
  }
}

/** A road state fed by hand: vehicles are where a test says, at the speed it says. */
class Watched {
  readonly world = new TrafficWorld(ROAD);
  readonly vehicles = new Map<string, Vehicle>();
  background = 1;
  readonly state = new RoadState({
    network: this.world.network,
    vehicles: () => this.vehicles.values(),
    isTelling: () => true,
    background: () => this.background,
    heatZoneFactor: () => 1,
  });

  async start(): Promise<this> {
    this.state.activate();
    await this.state.ready();
    this.state.changes();
    return this;
  }

  /** Puts vehicles on a road at a share of its free-flow speed. */
  drive(edge: Edge, share: number, count = 1, id = edge.id): void {
    for (let i = 0; i < count; i++) {
      const speed = (edge.freeFlowSpeed ?? edge.maxSpeed) * share;
      this.vehicles.set(`${id}/${i}`, {
        id: `${id}/${i}`,
        type: "car",
        currentEdge: edge,
        speed,
      } as Vehicle);
    }
  }

  run(seconds: number): void {
    for (let i = 0; i < seconds; i++) {
      this.state.afterVehicles({ index: i, dtMs: 1000, now: i * 1000 });
      if (i % 2 === 1) this.state.changes();
    }
  }

  async roads(): Promise<TrafficRoad[]> {
    return (await this.state.getSnapshot()).roads;
  }
}

/** The level of the piece of a way from one of its points to the next. */
function levelAt(roads: TrafficRoad[], way: number, from: number, to: number): TrafficLevel {
  const road = roads.find(
    ([w, a, b]) =>
      w === way &&
      Math.sign(b - a) === Math.sign(to - from) &&
      Math.min(a, b) <= Math.min(from, to) &&
      Math.max(a, b) >= Math.max(from, to)
  );
  return road?.[3] ?? 0;
}

describe("cutIntoStretches", () => {
  it("covers every direction of every road once, in stretches of some 250 m", () => {
    const world = new TrafficWorld(ROAD);
    const { edges, ofEdge, count } = cut(world);
    expect([...ofEdge].every((stretch) => stretch >= 0 && stretch < count)).toBe(true);
    expect(edges.flat()).toHaveLength(world.network.edgeCount);
    const lengths = edges
      .filter(([edge]) => edge.highway === "primary")
      .map((each) => each.reduce((sum, edge) => sum + edge.distance * 1000, 0));
    expect(Math.min(...lengths)).toBeGreaterThanOrEqual(190);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(310);
  });

  it("goes on over the end of a way", () => {
    const world = new TrafficWorld(ROAD);
    const { ofEdge, next } = cut(world);
    let stretch = ofEdge[world.network.edgeIndexOf(world.edge("p0", "p1"))];
    const last = ofEdge[world.network.edgeIndexOf(world.edge("p29", "p30"))];
    for (let i = 0; i < 20 && stretch !== last; i++) stretch = next[stretch];
    expect(stretch).toBe(last);
    expect(next[last]).toBe(-1);
  });

  it("does not take a few metres of link between small streets for a main road", () => {
    const world = new TrafficWorld({
      at: { a: [0, 0], b: [400, 0], c: [440, 30], d: [800, 400] },
      ways: [[["a", "b"]], [["b", "c"], { highway: "primary_link" }], [["c", "d"]]],
    });
    expect([...cut(world).main].every((main) => main === 0)).toBe(true);
  });

  it.each([
    ["left", ["s", "w", "n", "e", "s"]],
    ["right", ["s", "e", "n", "w", "s"]],
  ])("tells that traffic keeps %s from how a roundabout turns", (side, ring) => {
    const world = new TrafficWorld({
      at: {
        s: [0, -20],
        e: [20, 0],
        n: [0, 20],
        w: [-20, 0],
        far: [0, -300],
      },
      ways: [[["far", "s"]], [ring, { junction: "roundabout" }]],
    });
    expect(cut(world).driveSide).toBe(side);
  });
});

describe("the state of a road", () => {
  it("is free on a main road without vehicles, and nothing on a small one", async () => {
    const roads = await (await new Watched().start()).roads();
    expect(levelAt(roads, 0, 3, 4)).toBe(1);
    expect(levelAt(roads, 0, 4, 3)).toBe(1);
    expect(roads.filter(([way]) => way === SIDE)).toEqual([]);
  });

  it("stays free with a single slow vehicle on it", async () => {
    const watched = await new Watched().start();
    watched.drive(watched.world.edge("p5", "p6"), 0.1);
    watched.run(60);
    expect(new Set((await watched.roads()).map(([, , , level]) => level))).toEqual(new Set([1]));
  });

  it.each([
    [0.9, 1],
    [0.6, 2],
    [0.4, 3],
    [0.1, 4],
  ])(
    "at %f of the free-flow speed is %i, in the direction of the traffic only",
    async (share, level) => {
      const watched = await new Watched().start();
      watched.drive(watched.world.edge("p5", "p6"), share, 8);
      watched.run(120);
      const roads = await watched.roads();
      expect(levelAt(roads, 0, 5, 6)).toBe(level);
      expect(levelAt(roads, 0, 6, 5)).toBe(1);
      expect(levelAt(roads, 1, 10, 11)).toBe(1);
    }
  );

  it("does not change with every wobble around a limit", async () => {
    const watched = await new Watched().start();
    const edge = watched.world.edge("p5", "p6");
    watched.drive(edge, 0.6, 8);
    watched.run(300);
    let changes = 0;
    for (let i = 0; i < 40; i++) {
      watched.drive(edge, i % 2 ? 0.7 : 0.66, 8);
      for (let s = 0; s < 30; s++) watched.state.afterVehicles({ index: s, dtMs: 1000, now: 0 });
      if (watched.state.changes()) changes++;
    }
    expect(changes).toBeLessThanOrEqual(1);
  });

  it("shows a small road while it is slow", async () => {
    const watched = await new Watched().start();
    const edge = watched.world.edge("p15", "side");
    watched.drive(edge, 0.2, 5);
    watched.run(120);
    expect(levelAt(await watched.roads(), SIDE, 0, 1)).toBe(4);
    watched.drive(edge, 1, 5);
    watched.run(900);
    expect(levelAt(await watched.roads(), SIDE, 0, 1)).toBe(0);
  });

  it("goes back to free when the traffic has gone", async () => {
    const watched = await new Watched().start();
    watched.drive(watched.world.edge("p5", "p6"), 0.1, 8);
    watched.run(120);
    watched.vehicles.clear();
    watched.run(900);
    expect(levelAt(await watched.roads(), 0, 5, 6)).toBe(1);
  });

  it("is jammed where the road is closed, whatever was seen there before", async () => {
    const watched = await new Watched().start();
    const edge = watched.world.edge("p5", "p6");
    watched.drive(edge, 1, 8);
    watched.run(60);
    watched.world.network.setIncidentEdges(new Map([[edge.id, 0]]));
    watched.run(2);
    expect(levelAt(await watched.roads(), 0, 5, 6)).toBe(4);
    expect(levelAt(await watched.roads(), 0, 6, 5)).toBe(1);
  });

  it("shows a road closed both ways as closed both ways, until it opens", async () => {
    const watched = await new Watched().start();
    const { network } = watched.world;
    const there = watched.world.edge("p5", "p6");
    const back = network.getOppositeEdge(there) as Edge;
    network.setIncidentEdges(
      new Map([
        [there.id, 0],
        [back.id, 0],
      ])
    );
    watched.run(2);
    expect(levelAt(await watched.roads(), 0, 5, 6)).toBe(4);
    expect(levelAt(await watched.roads(), 0, 6, 5)).toBe(4);
    network.clearIncidentEdges();
    watched.run(2);
    expect(levelAt(await watched.roads(), 0, 5, 6)).toBe(1);
    expect(levelAt(await watched.roads(), 0, 6, 5)).toBe(1);
  });

  it("without vehicles is how fast one could drive there", async () => {
    const watched = new Watched();
    watched.background = 0.6;
    const roads = await (await watched.start()).roads();
    expect(levelAt(roads, 0, 5, 6)).toBe(2);
  });
});

describe("what readers are sent", () => {
  it("is only what changed, numbered without gaps", async () => {
    const watched = await new Watched().start();
    const { seq } = await watched.state.getSnapshot();
    expect(watched.state.changes()).toBeNull();
    watched.drive(watched.world.edge("p5", "p6"), 0.1, 8);
    for (let s = 0; s < 60; s++) watched.state.afterVehicles({ index: s, dtMs: 1000, now: 0 });
    const changes = watched.state.changes();
    expect(changes?.seq).toBe(seq + 1);
    expect(levelAt(changes?.roads ?? [], 0, 5, 6)).toBe(4);
    expect(changes?.roads.length).toBeLessThan(5);
  });

  it("skips a number after a reset, so that they read it all again", async () => {
    const watched = await new Watched().start();
    watched.drive(watched.world.edge("p5", "p6"), 0.1, 8);
    watched.run(120);
    const { seq } = await watched.state.getSnapshot();
    watched.vehicles.clear();
    watched.state.reset();
    expect(levelAt(await watched.roads(), 0, 5, 6)).toBe(1);
    // Reading in between does not keep it from the others.
    expect(watched.state.changes()).toEqual({ seq: seq + 2, roads: [] });
  });

  it("is nothing while a replay is shown, and what it was after it", async () => {
    const watched = await new Watched().start();
    watched.drive(watched.world.edge("p5", "p6"), 0.1, 8);
    watched.run(120);
    const { seq } = await watched.state.getSnapshot();
    watched.state.hide(true);
    expect(watched.state.changes()).toEqual({ seq: seq + 2, roads: [] });
    expect(watched.state.changes()).toBeNull();
    expect(await watched.roads()).toEqual([]);
    watched.state.hide(false);
    expect(watched.state.changes()).toEqual({ seq: seq + 4, roads: [] });
    expect(levelAt(await watched.roads(), 0, 5, 6)).toBe(4);
  });
});

describe("with the realistic traffic model", () => {
  /** 1200 m of road to a signal and 600 m beyond, crossed by a street. */
  const SIGNAL: WorldMap = {
    at: { w: [-1200, 0], x: [0, 0], e: [600, 0], n: [0, 200], s: [0, -200] },
    ways: [[["w", "x", "e"], { highway: "primary" }], [["n", "x", "s"]]],
    tags: { x: { highway: "traffic_signals" } },
  };

  /** The worst level on the approach over the time given, while a queue stands there. */
  async function worstWith(queued: number, seconds: number): Promise<number> {
    const world = new TrafficWorld(SIGNAL);
    const { roadState } = world.vehicles;
    roadState.activate();
    await roadState.ready();
    roadState.changes();
    // They come to a red light.
    const approach = world.edge("w", "x").id;
    const color = () => {
      const { approaches, state } = world.vehicles.getSignals().signals[0];
      return state[approaches.find(({ edgeId }) => edgeId === approach)?.phase as number];
    };
    while (color() === "R") world.run(1);
    while (color() !== "R") world.run(1);
    for (let i = 0; i < queued; i++) world.add(`q${i}`, ["w", "x", "e"], 1190 - i * 8);
    let worst = 0;
    for (let i = 0; i < seconds; i += 10) {
      world.run(10);
      roadState.changes();
      worst = Math.max(worst, levelAt((await roadState.getSnapshot()).roads, 0, 0, 1));
    }
    return worst;
  }

  it("does not take a queue at a red light for a jam", async () => {
    expect(await worstWith(8, 120)).toBe(1);
  });

  it("takes a queue that one green does not clear for one", async () => {
    expect(await worstWith(120, 400)).toBeGreaterThanOrEqual(3);
  });
});
