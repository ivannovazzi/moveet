import { afterAll, describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { RoadNetwork } from "../../modules/RoadNetwork";
import type { RouteKernel } from "../../modules/pathfinding/routeKernel";
import { DEFAULT_FREE_FLOW_FACTORS } from "../../modules/roadnetwork/types";
import type { Edge, HighwayType, Node } from "../../types";
import { mulberry32 } from "../../utils/rng";
import { buildGraph, createRouteKernel } from "../../workers/pathfinding-worker";
import { randomNetwork, tiedNetwork } from "../fixtures/randomNetwork";
import { writeTmpNetwork } from "../fixtures/turnGrid";

/**
 * The three A* implementations (the object-graph search in `PathfindingEngine`,
 * and the flat TypeScript and Blood kernels of the workers) must return the SAME
 * route, edge for edge, whatever is asked of them. "Equally cheap" would not do:
 * runs are reproducible only if the choice between equal routes is too.
 */

/** The contraction hierarchy may choose another of several equal routes: see cch.test.ts. */
const KERNELS = ["blood", "typescript"] as const;

const RATIO = 1.3;
/** Requests per network and set of conditions. */
const QUERIES = 150;

const tmpFiles: string[] = [];
afterAll(() => {
  for (const f of tmpFiles) fs.rmSync(f, { force: true });
});

interface Implementations {
  network: RoadNetwork;
  nodes: Node[];
  edges: Edge[];
  kernels: RouteKernel[];
}

function load(
  file: string,
  landmarkCount: number,
  driveSide: "left" | "right" = "right"
): Implementations {
  const network = new RoadNetwork(file, { landmarkCount, driveSide, speedProfileRatio: RATIO });
  const kernels = KERNELS.map((name) => {
    const graph = buildGraph(file, landmarkCount, DEFAULT_FREE_FLOW_FACTORS, driveSide, RATIO);
    const kernel = createRouteKernel(graph, name, (reason) => {
      throw new Error(`${name} kernel fell back: ${reason}`);
    });
    expect(kernel.kernel).toBe(name);
    return kernel;
  });
  const edges = Array.from({ length: network.edgeCount }, (_, i) => network.edgeAt(i)!);
  // @ts-expect-error: private graph, as the other RoadNetwork tests do.
  const nodes = [...(network.nodes as Map<string, Node>).values()];
  return { network, nodes, edges, kernels };
}

/** Runs one request everywhere and returns the agreed edge ids. */
function agree(
  { network, kernels }: Implementations,
  start: Node,
  end: Node,
  incidents?: Map<string, number>,
  arrival?: Edge
): string[] | null {
  const reference = network.findRoute(start, end, arrival);
  const expected = reference?.edges.map((e) => e.id) ?? null;
  for (const kernel of kernels) {
    const route = kernel.findRoute(
      start.id,
      end.id,
      incidents && Object.fromEntries(incidents),
      undefined,
      arrival && { edgeId: arrival.id, startId: arrival.start.id }
    );
    expect(route?.edgeIds ?? null, `${kernel.kernel}: ${start.id} to ${end.id}`).toEqual(expected);
    // Summed in the same order, so equal to the last bit.
    expect(route?.distance).toBe(reference?.distance);
    if (reference) expect(kernel.expanded).toBe(network.lastExpandedNodes);
  }
  return expected;
}

const fixture = (name: string) => path.join(__dirname, "..", "fixtures", name);

describe("the A* kernels agree on the committed fixtures", () => {
  for (const name of ["test-network.geojson", "integration-network.geojson"]) {
    for (const landmarks of [0, 3, 4]) {
      it(`for every node pair in ${name} with ${landmarks} landmarks`, () => {
        const all = load(fixture(name), landmarks);
        let routes = 0;
        for (const start of all.nodes) {
          for (const end of all.nodes) if (agree(all, start, end)?.length) routes++;
        }
        expect(routes).toBeGreaterThan(20);
      });
    }
  }
});

describe("the worker graph names its roads as the main-thread one does", () => {
  it("with and without OSM ids, whatever else the file says", () => {
    const features = randomNetwork(5, 6);
    // Turn restrictions name roads by these ids, so both graphs must agree.
    features.forEach((feature, i) => {
      const properties = feature.properties as Record<string, unknown>;
      if (i % 3 === 0) delete properties["@id"];
      if (i % 3 === 1) properties.streetId = "stale";
    });
    const file = writeTmpNetwork(features);
    tmpFiles.push(file);
    const network = new RoadNetwork(file, { landmarkCount: 0 });
    const main = new Map<string, string>();
    for (let i = 0; i < network.edgeCount; i++) {
      const edge = network.edgeAt(i)!;
      main.set(edge.id, edge.streetId);
    }
    const worker = new Map(
      [...buildGraph(file, 0).values()].flatMap((n) => n.edges.map((e) => [e.id, e.streetId]))
    );
    expect(worker).toEqual(main);
    expect([...main.values()].some((id) => id.startsWith("feature-"))).toBe(true);
  });
});

describe("the A* kernels agree on random networks", () => {
  const cases = [
    { seed: 1, landmarks: 4, driveSide: "left" },
    { seed: 2, landmarks: 4, driveSide: "right" },
    { seed: 3, landmarks: 0, driveSide: "right" },
    { seed: 4, landmarks: 5, driveSide: "right" },
  ] as const;

  for (const { seed, landmarks, driveSide } of cases) {
    describe(`seed ${seed}, ${landmarks} landmarks, ${driveSide}-hand traffic`, () => {
      const file = writeTmpNetwork(randomNetwork(seed, 14));
      tmpFiles.push(file);
      const all = load(file, landmarks, driveSide);
      const { network, nodes, edges, kernels } = all;
      const { next: random } = mulberry32(seed + 100);
      const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];

      /** Random requests, half of them from a vehicle already on an edge. */
      const compare = (incidents?: () => Map<string, number>) => {
        let found = 0;
        for (let q = 0; q < QUERIES; q++) {
          const current = incidents?.();
          network.setIncidentEdges(current ?? new Map());
          const arrival = q % 2 === 0 ? pick(edges) : undefined;
          if (agree(all, arrival?.end ?? pick(nodes), pick(nodes), current, arrival)) found++;
        }
        network.clearIncidentEdges();
        expect(found).toBeGreaterThan(QUERIES / 3);
      };
      const randomIncidents = () =>
        new Map(Array.from({ length: 40 }, () => [pick(edges).id, pick([0, 0, 0.1, 0.5, 1])]));

      it("has turn bans to respect", () => {
        expect(network.getTurnBans().size).toBeGreaterThan(5);
      });

      it("with nothing going on", () => compare());

      it("with closures and slowdowns, and again once they clear", () => {
        compare(randomIncidents);
        compare();
      });

      it("in bad weather, with incidents", () => {
        network.setWeatherFactor(0.6);
        for (const kernel of kernels) kernel.graph.setWeatherFactor(0.6);
        compare(randomIncidents);
        network.setWeatherFactor(1);
        for (const kernel of kernels) kernel.graph.setWeatherFactor(1);
        compare();
      });

      it("with learned speeds, replaced and then dropped", () => {
        const table = () => {
          const indices = edges.map((_, i) => i).filter(() => random() < 0.3);
          return {
            indices: Int32Array.from(indices),
            speeds: Float32Array.from(indices, () => 1 + random() * 120),
          };
        };
        const none = { indices: new Int32Array(0), speeds: new Float32Array(0) };
        for (const speeds of [table(), table(), none]) {
          network.setSpeedOverrides(speeds);
          for (const kernel of kernels) kernel.graph.setSpeedOverrides(speeds);
          compare(randomIncidents);
        }
      });

      it("for vehicles barred from some road classes", () => {
        // The main-thread search has no such filter. Closing every edge of the
        // barred classes asks it the same question.
        const barred: HighwayType[] = ["living_street"];
        const closed = new Map(
          edges.filter((e) => barred.includes(e.highway)).map((e) => [e.id, 0] as const)
        );
        network.setIncidentEdges(closed);
        let found = 0;
        for (let q = 0; q < QUERIES; q++) {
          const [start, end] = [pick(nodes), pick(nodes)];
          const expected = network.findRoute(start, end)?.edges.map((e) => e.id) ?? null;
          for (const kernel of kernels) {
            const route = kernel.findRoute(start.id, end.id, undefined, [...barred, "footway"]);
            expect(route?.edgeIds ?? null).toEqual(expected);
          }
          if (expected) found++;
        }
        network.clearIncidentEdges();
        expect(found).toBeGreaterThan(QUERIES / 4);
      });

      it("gives the same answers when asked again", () => {
        const requests = Array.from({ length: 30 }, () => [pick(nodes).id, pick(nodes).id]);
        for (const kernel of kernels) {
          const ask = () => requests.map(([a, b]) => kernel.findRoute(a, b));
          expect(ask()).toEqual(ask());
        }
      });
    });
  }
});

describe("the A* kernels agree on which of several equal routes to return", () => {
  for (const seed of [1, 2, 3]) {
    it(`along a chain of mirror-image alternatives (seed ${seed})`, () => {
      const file = writeTmpNetwork(tiedNetwork(seed, 9));
      tmpFiles.push(file);
      const all = load(file, seed - 1);
      const { network, nodes } = all;
      for (const start of nodes) for (const end of nodes) agree(all, start, end);

      // The routes really are tied: closing the way chosen round one diamond
      // leads to a different route of the same length.
      const byLongitude = nodes.toSorted((a, b) => a.coordinates[1] - b.coordinates[1]);
      const [west, east] = [byLongitude[0], byLongitude.at(-1)!];
      const chosen = network.findRoute(west, east)!;
      const closed = new Map([[chosen.edges[8].id, 0]]);
      network.setIncidentEdges(closed);
      const other = agree(all, west, east, closed)!;
      expect(other).not.toEqual(chosen.edges.map((e) => e.id));
      expect(network.findRoute(west, east)!.distance).toBeCloseTo(chosen.distance, 12);
    });
  }
});
