import path from "path";
import { describe, expect, it } from "vitest";
import { loadBloodKernel } from "../../modules/pathfinding/bloodKernel";
import { FlatGraph } from "../../modules/pathfinding/flatGraph";
import { flatSearch, type SearchFunction } from "../../modules/pathfinding/flatSearch";
import { NODE_MASK, packRoads, type RoadTables } from "../../modules/pathfinding/roadTables";
import type { Edge, Node } from "../../types";
import { runToEnd } from "../../utils/sliced";
import { mulberry32 } from "../../utils/rng";

/**
 * Entries with equal keys must leave the frontier in edge order, wherever they
 * are kept: at the top of the heap, deeper in it, or held back beside it. Here
 * every cost is a small whole number and the straight-line bound is zero, so
 * nearly every comparison is a tie, and each kernel is checked against a frontier
 * that is just a list searched for its smallest entry.
 */

const SIZE = 9;
/** A node no road leads to: a search for it empties the frontier. */
const UNREACHABLE = SIZE * SIZE;

/** A square grid of two-way roads, all nodes in one spot. */
function grid(): RoadTables {
  const nodes = Array.from({ length: SIZE * SIZE + 1 }, (_, index): Node => {
    return { id: String(index), coordinates: [0, 0], connections: [], degree: 4 };
  });
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      const start = nodes[row * SIZE + col];
      const link = (r: number, c: number) => {
        if (r < 0 || c < 0 || r >= SIZE || c >= SIZE) return;
        const end = nodes[r * SIZE + c];
        const road = { highway: "residential", maxSpeed: 50, surface: "asphalt", distance: 1 };
        const id = `${start.id}-${end.id}`;
        start.connections.push({ ...road, id, start, end, bearing: 0, oneway: false } as Edge);
      };
      link(row, col + 1);
      link(row + 1, col);
      link(row, col - 1);
      link(row - 1, col);
    }
  }
  return runToEnd(
    packRoads(new Map(nodes.map((node) => [node.id, node])), {
      turnBans: new Map(),
      driveSide: "right",
      maxNetworkSpeed: 100,
      landmarks: null,
    })
  );
}

/**
 * Prices the graph in whole numbers. The packer lists the turns off an edge in
 * edge order; shuffling them makes edges reach the frontier in any order.
 */
function tie(graph: FlatGraph, seed: number): void {
  const { next: random } = mulberry32(seed);
  const { edgeF, edgeI, turnF, turnI } = graph;
  for (let e = 0; e < graph.edgeCount; e++) edgeF[e * 4] = random() < 0.8 ? 1 : 2;
  for (let t = 0; t < graph.roads.turnCount; t++) turnF[t * 2] = random() < 0.8 ? 0 : 1;
  for (let e = 0; e < graph.edgeCount; e++) {
    const first = edgeI[e * 8 + 7];
    for (let t = edgeI[e * 8 + 15] - 1; t > first; t--) {
      const other = first + Math.floor(random() * (t - first + 1));
      const to = turnI[t * 4 + 2];
      turnI[t * 4 + 2] = turnI[other * 4 + 2];
      turnI[other * 4 + 2] = to;
    }
  }
}

interface Trace {
  last: number;
  expanded: number;
  /** Per edge: 0 untouched, 1 reached, 2 expanded. */
  state: number[];
  /** Per edge: the edge before it, or null when untouched. */
  prev: (number | null)[];
}

/** The search as specified: always expand the smallest (key, edge index). */
function reference(graph: FlatGraph, start: number, target: number, arrival: number): Trace {
  const { edgeF, edgeI, turnF, turnI } = graph;
  const cost = new Array<number>(graph.edgeCount).fill(Infinity);
  const state = new Array<number>(graph.edgeCount).fill(0);
  const prev = new Array<number | null>(graph.edgeCount).fill(null);
  const open: [key: number, edge: number][] = [];
  let expanded = 0;

  const reach = (e: number, key: number, from: number) => {
    if (state[e] === 2 || key >= cost[e]) return;
    cost[e] = key;
    state[e] = 1;
    prev[e] = from;
    open.push([key, e]);
  };
  const turnsOff = (from: number, g: number, before: number) => {
    for (let t = edgeI[from * 8 + 7]; t < edgeI[from * 8 + 15]; t++) {
      const e = turnI[t * 4 + 2];
      reach(e, g + edgeF[e * 4] + turnF[t * 2], before);
    }
  };

  if (arrival >= 0) turnsOff(arrival, 0, -1);
  else {
    const { firstEdge } = graph.roads;
    for (let e = firstEdge[start]; e < firstEdge[start + 1]; e++) {
      reach(e, edgeF[e * 4], -1);
    }
  }
  while (open.length > 0) {
    open.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const [key, e] = open.shift()!;
    if (state[e] === 2) continue;
    expanded++;
    if ((edgeI[e * 8 + 6] & NODE_MASK) === target) return { last: e, expanded, state, prev };
    state[e] = 2;
    turnsOff(e, key, e);
  }
  return { last: -1, expanded, state, prev };
}

function trace(
  search: SearchFunction,
  graph: FlatGraph,
  start: number,
  target: number,
  arrival: number
): Trace {
  graph.beginSearch(target);
  const { last, expanded } = search(graph, start, target, arrival, 0);
  const edges = Array.from({ length: graph.edgeCount }, (_, e) => e);
  const state = edges.map((e) => Math.max(0, graph.edgeI[e * 8 + 4] - graph.search * 2 + 1));
  const prev = edges.map((e) => (state[e] > 0 ? graph.edgeI[e * 8 + 5] : null));
  return { last, expanded, state, prev };
}

function kernels() {
  const wasm = path.join(__dirname, "..", "..", "..", "kernel", "pathfinding.wasm");
  return {
    typescript: { graph: new FlatGraph(grid(), null), search: flatSearch },
    blood: loadBloodKernel(wasm, grid(), null),
  };
}

/** Start nodes, half of them with an arrival edge, and targets of which a third are unreachable. */
function requests(graph: FlatGraph, seed: number): [number, number, number][] {
  const { next: random } = mulberry32(seed + 1000);
  return Array.from({ length: 12 }, (_, q) => {
    const arrival = q % 2 === 0 ? -1 : Math.floor(random() * graph.edgeCount);
    const start =
      arrival < 0 ? Math.floor(random() * UNREACHABLE) : graph.edgeI[arrival * 8 + 6] & NODE_MASK;
    return [start, q % 3 === 0 ? UNREACHABLE : Math.floor(random() * UNREACHABLE), arrival];
  });
}

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

describe("equal keys leave the frontier in edge order", () => {
  for (const name of ["typescript", "blood"] as const) {
    it(`in the ${name} kernel`, () => {
      const { graph, search } = kernels()[name];
      for (const seed of SEEDS) {
        tie(graph, seed);
        for (const [start, target, arrival] of requests(graph, seed)) {
          expect(
            trace(search, graph, start, target, arrival),
            `seed ${seed}, ${start} to ${target}, arriving on ${arrival}`
          ).toEqual(reference(graph, start, target, arrival));
        }
      }
    });
  }

  it("and the kernels keep their frontiers alike, entry for entry", () => {
    // Which of two tied new entries is held back changes no route, because the
    // held entry is compared with the heap before either is taken. It does change
    // what is written to the heap, where the two kernels must stay in step.
    const { typescript, blood } = kernels();
    for (const seed of SEEDS) {
      tie(typescript.graph, seed);
      tie(blood.graph, seed);
      for (const [start, target, arrival] of requests(typescript.graph, seed)) {
        for (const { graph, search } of [typescript, blood]) {
          graph.heapKeys.fill(0);
          graph.heapIds.fill(0);
          trace(search, graph, start, target, arrival);
        }
        expect([...blood.graph.heapIds]).toEqual([...typescript.graph.heapIds]);
        expect([...blood.graph.heapKeys]).toEqual([...typescript.graph.heapKeys]);
      }
    }
  });
});
