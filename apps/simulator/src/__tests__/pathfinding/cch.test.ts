import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { CchMetric, contract } from "../../modules/pathfinding/cch/cch";
import { MAX_PRICE_SETS } from "../../modules/pathfinding/cch/hierarchyRoutes";
import { RoadGraph, type RouteIncidents } from "../../modules/pathfinding/roadGraph";
import { NODE_MASK } from "../../modules/pathfinding/roadTables";
import type { PathfindingKernel } from "../../modules/pathfinding/routeKernel";
import { mulberry32 } from "../../utils/rng";
import { randomNetwork, tiedNetwork } from "../fixtures/randomNetwork";
import { writeTmpNetwork } from "../fixtures/turnGrid";
import { incidentsOn, WorkerGraph } from "../fixtures/workerGraph";

/**
 * The hierarchy must find routes as cheap as the A* kernels do under every
 * condition a request can come with, and its TypeScript and Blood searches must
 * return the same route, edge for edge. Between equally cheap routes it may choose
 * another one than A*.
 */

const QUERIES = 200;
const RATIO = 1.3;

const tmpFiles: string[] = [];
afterAll(() => {
  for (const file of tmpFiles) fs.rmSync(file, { force: true });
});
function tmpNetwork(features: Record<string, unknown>[]): string {
  const file = writeTmpNetwork(features);
  tmpFiles.push(file);
  return file;
}

/** What a route costs; Infinity when it breaks a turn ban or uses a closed road. */
function costOf(graph: RoadGraph, route: number[], arrival: number): number {
  const { firstTurn, turnTo, turnCost } = graph.roads;
  let cost = 0;
  let previous = arrival;
  for (const edge of route) {
    cost += graph.cost[edge];
    if (previous >= 0) {
      const turn = turnTo.subarray(firstTurn[previous], firstTurn[previous + 1]).indexOf(edge);
      cost += turn < 0 ? Infinity : turnCost[firstTurn[previous] + turn];
    }
    previous = edge;
  }
  return cost;
}

interface Conditions {
  incidents?: RouteIncidents;
  restricted?: string[];
}

function load(file: string, seed: number) {
  const map = new WorkerGraph(file, {
    landmarkCount: 4,
    driveSide: "left",
    speedProfileRatio: RATIO,
  });
  const [astar, blood, typescript] = (
    ["typescript", "hierarchy", "hierarchy-typescript"] satisfies PathfindingKernel[]
  ).map((name) => {
    const kernel = map.kernel(name);
    expect(kernel.kernel).toBe(name);
    return kernel;
  });
  const { graph } = astar;
  const { edgeEnd, freeFlow } = map.roads;
  const { next } = mulberry32(seed + 50);
  const pick = (count: number) => Math.floor(next() * count);

  const price = (route: number[], arrival: number, { incidents }: Conditions) => {
    incidents?.edges.forEach((edge, i) => graph.setIncident(edge, incidents.factors[i]));
    const cost = costOf(graph, route, arrival);
    graph.clearIncidents();
    return cost;
  };

  /** Asks all three the same questions and returns how many had a route. */
  const compare = (conditions: Conditions = {}, queries = QUERIES, atLeast = queries / 5) => {
    let found = 0;
    for (let q = 0; q < queries; q++) {
      // Half of the requests come from a vehicle already on an edge.
      const arrival = q % 2 === 0 ? pick(graph.edgeCount) : -1;
      const start = arrival >= 0 ? edgeEnd[arrival] & NODE_MASK : pick(graph.nodeCount);
      const target = pick(graph.nodeCount);
      const { incidents, restricted } = conditions;
      const ask = [start, target, incidents, restricted, arrival] as const;
      const expected = astar.findRoute(...ask);
      const route = blood.findRoute(...ask);
      expect(typescript.findRoute(...ask)).toEqual(route);
      expect(route === null).toBe(expected === null);
      if (!route || !expected || route.edges.length === 0) continue;
      found++;
      expect(edgeEnd[route.edges.at(-1)!] & NODE_MASK).toBe(target);
      if (route.edges.join() === expected.edges.join()) {
        expect(route.distance).toBe(expected.distance);
        continue;
      }
      const cost = price(expected.edges, arrival, conditions);
      const own = price(route.edges, arrival, conditions);
      expect(Math.abs(own - cost)).toBeLessThanOrEqual(cost * 1e-13);
    }
    expect(found).toBeGreaterThanOrEqual(atLeast);
    return found;
  };
  return { astar, blood, typescript, graph, freeFlow, pick, next, compare };
}

const fixture = (name: string) => path.join(__dirname, "..", "fixtures", name);
const networks: [name: string, file: () => string][] = [
  ["integration-network", () => fixture("integration-network.geojson")],
  ...[1, 2, 3].map((seed): [string, () => string] => [
    `random network ${seed}`,
    () => tmpNetwork(randomNetwork(seed, 14)),
  ]),
];

describe("the contraction hierarchy finds the cheapest routes", () => {
  networks.forEach(([name, file], seed) => {
    describe(`on ${name}`, () => {
      const { astar, blood, typescript, graph, freeFlow, pick, next, compare } = load(file(), seed);
      const kernels = [astar, blood, typescript];
      const someIncidents = (count: number) =>
        incidentsOn(
          Array.from({ length: count }, (_, i) => [pick(graph.edgeCount), i % 2 === 0 ? 0 : 0.2])
        );

      it("with nothing going on", () => {
        compare();
      });

      it("through closures and slowdowns that come, change and go between requests", () => {
        for (let round = 0; round < 12; round++) {
          compare({ incidents: someIncidents(round % 4) }, 30);
        }
        compare();
      });

      it("for vehicles barred from some road classes, with and without incidents", () => {
        const restricted = ["living_street", "footway"];
        compare({ restricted });
        const incidents = someIncidents(5);
        // In turns, so each set of prices misses changes made for the other.
        for (let round = 0; round < 5; round++) {
          compare({ restricted, incidents }, 20);
          compare({ incidents: someIncidents(3) }, 20);
        }
        compare({ restricted });
      });

      it("for more combinations of barred classes than are kept", () => {
        const classes = ["motorway", "primary", "tertiary", "unclassified", "living_street"];
        const restrictions = classes.flatMap((a, i) => classes.slice(i).map((b) => [a, b]));
        expect(restrictions.length).toBeGreaterThan(MAX_PRICE_SETS * 2);
        let found = 0;
        for (const restricted of restrictions) {
          // With two classes barred, few places can still be reached.
          found += compare({ restricted, incidents: someIncidents(2) }, 30, 0);
        }
        expect(found).toBeGreaterThan(100);
        compare();
      });

      it("in bad weather", () => {
        const incidents = someIncidents(4);
        compare({ incidents });
        for (const factor of [0.6, 0.85]) {
          for (const kernel of kernels) kernel.graph.setWeatherFactor(factor);
          compare({ incidents });
          compare({ restricted: ["primary"] });
        }
        for (const kernel of kernels) kernel.graph.setWeatherFactor(1);
        compare();
      });

      it("with learned speeds, a few at a time and many at once", () => {
        const incidents = someIncidents(4);
        for (const share of [0.01, 0.002, 0.5, 0]) {
          const learned = [...freeFlow.keys()].filter(() => next() < share);
          const table = {
            indices: Int32Array.from(learned),
            speeds: Float32Array.from(learned, (e) => freeFlow[e] * (0.2 + next() * 2)),
          };
          for (const kernel of kernels) kernel.graph.setSpeedOverrides(table);
          compare({ incidents }, 60);
          compare({ incidents, restricted: ["residential"] }, 60);
        }
        compare();
      });

      it("and the graph is left as the A* kernels have it", () => {
        compare();
        expect([...blood.graph.cost]).toEqual([...graph.cost]);
      });
    });
  });
});

describe("between equally cheap routes", () => {
  for (const seed of [1, 2, 3]) {
    it(`along a chain of mirror images, any may win but none that costs more (seed ${seed})`, () => {
      const { compare, graph } = load(tmpNetwork(tiedNetwork(seed, 9)), seed);
      compare();
      for (let e = 0; e < graph.edgeCount; e++)
        compare({ incidents: incidentsOn([[e, 0]]) }, 20, 0);
      compare();
    });
  }
});

describe("refreshing the prices", () => {
  const bytes = (view: Float64Array | Int32Array) =>
    new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

  // Along a chain of mirror images almost every price is a tie, so this also shows
  // that the choice between equal ways does not depend on what happened before.
  for (const [name, features] of [
    ["a random network", randomNetwork(7, 12)],
    ["a chain of equal alternatives", tiedNetwork(2, 40)],
  ] as const) {
    it(`ends in the same state as pricing everything again, on ${name}`, () => {
      const { roads } = new WorkerGraph(tmpNetwork(features));
      const graph = new RoadGraph(roads, null);
      const tables = contract(roads);
      const metrics = [0, graph.highwayMask(["primary"])].map(
        (mask) => new CchMetric(graph, tables, mask)
      );
      const { next } = mulberry32(9);
      const pick = () => Math.floor(next() * graph.edgeCount);
      for (let round = 0; round < 60; round++) {
        const changed = Array.from({ length: 1 + (round % 5) }, pick);
        if (round % 6 === 5) {
          changed.push(...graph["incidentEdges"]);
          graph.clearIncidents();
        } else {
          for (const edge of changed) graph.setIncident(edge, round % 3 === 0 ? 0 : 0.5);
        }
        for (const metric of metrics) {
          metric.update(changed);
          const fresh = new CchMetric(graph, tables, metric.mask);
          for (const part of ["up", "down", "midUp", "midDown"] as const) {
            // Bytes, because toEqual takes seconds over this many numbers.
            expect(Buffer.compare(bytes(metric[part]), bytes(fresh[part]))).toBe(0);
          }
        }
      }
    });
  }

  it("prices again only what a change touches, and nothing when nothing changed", () => {
    const { blood } = load(tmpNetwork(randomNetwork(8, 20)), 1);
    const update = vi.spyOn(CchMetric.prototype, "update");
    const customize = vi.spyOn(CchMetric.prototype, "customize");
    try {
      blood.findRoute(0, 50, incidentsOn([[10, 0]]));
      blood.findRoute(1, 60, incidentsOn([[10, 0]]));
      expect(update).toHaveBeenCalledTimes(1);
      blood.findRoute(1, 60);
      expect(update).toHaveBeenCalledTimes(2);
      expect(customize).not.toHaveBeenCalled();
      blood.graph.setWeatherFactor(0.5);
      blood.findRoute(1, 60);
      blood.findRoute(2, 60);
      expect(customize).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("a node with a hundred roads", () => {
  it("is a place to start from and to go to", () => {
    const hub = [36.8, -1.3];
    const features = Array.from({ length: 100 }, (_, i) => {
      const angle = (i / 100) * 2 * Math.PI;
      return {
        type: "Feature",
        properties: { "@id": i + 1, highway: "residential" },
        geometry: {
          type: "LineString",
          coordinates: [hub, [hub[0] + Math.cos(angle) / 100, hub[1] + Math.sin(angle) / 100]],
        },
      };
    });
    const { astar, blood, graph } = load(tmpNetwork(features), 1);
    for (let node = 0; node < graph.nodeCount; node++) {
      expect(blood.findRoute(0, node)).toEqual(astar.findRoute(0, node));
      expect(blood.findRoute(node, 0)).toEqual(astar.findRoute(node, 0));
    }
  });
});
