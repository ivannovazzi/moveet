import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { CchMetric, CchTopology } from "../../modules/pathfinding/cch/cch";
import { MAX_PRICE_SETS } from "../../modules/pathfinding/cch/hierarchyRoutes";
import type { FlatGraph } from "../../modules/pathfinding/flatGraph";
import type { KernelRoute, PathfindingKernel } from "../../modules/pathfinding/routeKernel";
import { DEFAULT_FREE_FLOW_FACTORS } from "../../modules/roadnetwork/types";
import { mulberry32 } from "../../utils/rng";
import { buildGraph, createRouteKernel, type WorkerEdge } from "../../workers/pathfinding-worker";
import { randomNetwork, tiedNetwork } from "../fixtures/randomNetwork";
import { writeTmpNetwork } from "../fixtures/turnGrid";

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
function costOf(graph: FlatGraph, route: number[], arrival: number): number {
  const { edgeF, edgeI, turnF, turnI } = graph;
  let cost = 0;
  let previous = arrival;
  for (const edge of route) {
    cost += edgeF[edge * 4];
    if (previous >= 0) {
      let turn = Infinity;
      for (let t = edgeI[previous * 8 + 7]; t < edgeI[(previous + 1) * 8 + 7]; t++) {
        if (turnI[t * 4 + 2] === edge) turn = turnF[t * 2];
      }
      cost += turn;
    }
    previous = edge;
  }
  return cost;
}

interface Conditions {
  incidents?: Record<string, number>;
  restricted?: string[];
}

function load(file: string, seed: number) {
  const nodes = buildGraph(file, 4, DEFAULT_FREE_FLOW_FACTORS, "left", RATIO);
  const [astar, blood, typescript] = (
    ["typescript", "hierarchy", "hierarchy-typescript"] satisfies PathfindingKernel[]
  ).map((name) => {
    const kernel = createRouteKernel(nodes, name, (reason) => {
      throw new Error(reason);
    });
    expect(kernel.kernel).toBe(name);
    return kernel;
  });
  const { graph } = astar;
  const ids = [...nodes.keys()];
  const edges: WorkerEdge[] = [...nodes.values()].flatMap((node) => node.edges);
  // Parallel roads between two nodes share an id, which then says too little here.
  const byId = new Map<string, number[]>();
  for (const { id, index } of edges) byId.set(id, [...(byId.get(id) ?? []), index]);
  const { next } = mulberry32(seed + 50);
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)];

  const price = (route: KernelRoute | null, arrival: number, { incidents }: Conditions) => {
    if (!route) return Infinity;
    for (const id in incidents) {
      for (const e of byId.get(id) ?? []) graph.setIncident(e, incidents[id]);
    }
    let best = [{ edges: [] as number[], cost: 0 }];
    for (const id of route.edgeIds) {
      best = byId.get(id)!.map((edge) => {
        const ways = best.map((way) => {
          const path = [...way.edges, edge];
          return { edges: path, cost: costOf(graph, path, arrival) };
        });
        return ways.reduce((a, b) => (b.cost < a.cost ? b : a));
      });
    }
    graph.clearIncidents();
    return Math.min(...best.map((way) => way.cost));
  };

  /** Asks all three the same questions and returns how many had a route. */
  const compare = (conditions: Conditions = {}, queries = QUERIES, atLeast = queries / 5) => {
    let found = 0;
    for (let q = 0; q < queries; q++) {
      // Half of the requests come from a vehicle already on an edge.
      const arrival = q % 2 === 0 ? pick(edges) : undefined;
      const start = arrival ? arrival.endNodeId : pick(ids);
      const ask = [
        start,
        pick(ids),
        conditions.incidents,
        conditions.restricted,
        arrival && { edgeId: arrival.id, startId: arrival.startNodeId },
      ] as const;
      const expected = astar.findRoute(...ask);
      const route = blood.findRoute(...ask);
      expect(typescript.findRoute(...ask)).toEqual(route);
      expect(route === null).toBe(expected === null);
      if (!route || !expected || route.edgeIds.length === 0) continue;
      found++;
      expect(route.edgeIds.at(-1)!.endsWith(ask[1])).toBe(true);
      if (route.edgeIds.join() === expected.edgeIds.join()) {
        expect(route.distance).toBe(expected.distance);
        continue;
      }
      const from = arrival ? byId.get(arrival.id)![0] : -1;
      const cost = price(expected, from, conditions);
      expect(Math.abs(price(route, from, conditions) - cost)).toBeLessThanOrEqual(cost * 1e-13);
    }
    expect(found).toBeGreaterThanOrEqual(atLeast);
    return found;
  };
  return { astar, blood, typescript, graph, ids, edges, pick, next, compare };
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
      const { astar, blood, typescript, graph, edges, pick, next, compare } = load(file(), seed);
      const kernels = [astar, blood, typescript];
      const someIncidents = (count: number) =>
        Object.fromEntries(
          Array.from({ length: count }, (_, i) => [pick(edges).id, i % 2 === 0 ? 0 : 0.2])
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
          const learned = edges.filter(() => next() < share);
          const table = {
            indices: Int32Array.from(learned, (e) => e.index),
            speeds: Float32Array.from(learned, (e) => e.freeFlowSpeed * (0.2 + next() * 2)),
          };
          for (const kernel of kernels) kernel.graph.setSpeedOverrides(table);
          compare({ incidents }, 60);
          compare({ incidents, restricted: ["residential"] }, 60);
        }
        compare();
      });

      it("and the graph is left as the A* kernels have it", () => {
        compare();
        expect([...blood.graph.edgeF].filter((_, i) => i % 4 === 0)).toEqual(
          [...graph.edgeF].filter((_, i) => i % 4 === 0)
        );
      });
    });
  });
});

describe("between equally cheap routes", () => {
  for (const seed of [1, 2, 3]) {
    it(`along a chain of mirror images, any may win but none that costs more (seed ${seed})`, () => {
      const { compare, edges } = load(tmpNetwork(tiedNetwork(seed, 9)), seed);
      compare();
      for (const edge of edges) compare({ incidents: { [edge.id]: 0 } }, 20, 0);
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
      const { graph } = createRouteKernel(buildGraph(tmpNetwork(features), 0), "typescript");
      const topology = new CchTopology(graph);
      const metrics = [0, graph.highwayMask(["primary"])].map(
        (mask) => new CchMetric(graph, topology, mask)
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
          const fresh = new CchMetric(graph, topology, metric.mask);
          for (const part of ["up", "down", "midUp", "midDown"] as const) {
            // Bytes, because toEqual takes seconds over this many numbers.
            expect(Buffer.compare(bytes(metric[part]), bytes(fresh[part]))).toBe(0);
          }
        }
      }
    });
  }

  it("prices again only what a change touches, and nothing when nothing changed", () => {
    const { blood, ids, edges } = load(tmpNetwork(randomNetwork(8, 20)), 1);
    const update = vi.spyOn(CchMetric.prototype, "update");
    const customize = vi.spyOn(CchMetric.prototype, "customize");
    try {
      const incidents = { [edges[10].id]: 0 };
      blood.findRoute(ids[0], ids[50], incidents);
      blood.findRoute(ids[1], ids[60], { ...incidents });
      expect(update).toHaveBeenCalledTimes(1);
      blood.findRoute(ids[1], ids[60]);
      expect(update).toHaveBeenCalledTimes(2);
      expect(customize).not.toHaveBeenCalled();
      blood.graph.setWeatherFactor(0.5);
      blood.findRoute(ids[1], ids[60]);
      blood.findRoute(ids[2], ids[60]);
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
    const { astar, blood, ids } = load(tmpNetwork(features), 1);
    for (const id of ids) {
      expect(blood.findRoute(ids[0], id)).toEqual(astar.findRoute(ids[0], id));
      expect(blood.findRoute(id, ids[0])).toEqual(astar.findRoute(id, ids[0]));
    }
  });
});
