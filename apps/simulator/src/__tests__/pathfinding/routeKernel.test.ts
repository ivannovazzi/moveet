import { execFileSync } from "child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { EDGE_BYTES, FlatGraph, MAX_SEARCH } from "../../modules/pathfinding/flatGraph";
import { chord, EARTH_RADIUS_KM, spherePoint } from "../../modules/pathfinding/geo";
import { NumericHeap } from "../../modules/pathfinding/heap";
import {
  DEFAULT_PATHFINDING_KERNEL,
  PATHFINDING_KERNELS,
  type PathfindingKernel,
  type RouteKernel,
  usesHierarchy,
} from "../../modules/pathfinding/routeKernel";
import { calculateDistance } from "../../utils/helpers";
import { WorkerGraph } from "../fixtures/workerGraph";

const simulatorRoot = path.join(__dirname, "..", "..", "..");
const fixture = path.join(__dirname, "..", "fixtures", "integration-network.geojson");

/** Every route between a spread of nodes, for comparing kernels. */
function routes(kernel: RouteKernel, nodes: number[]) {
  return nodes.map((node, i) => kernel.findRoute(node, nodes[nodes.length - 1 - i]));
}

describe("RouteKernel fallback", () => {
  const graph = new WorkerGraph(fixture, { landmarkCount: 4 });
  const nodes = graph.nodeIds.map((_, i) => i);
  const expected = routes(graph.kernel("typescript"), nodes);

  it("searches the hierarchy in Blood by default, without a fallback", () => {
    const onFallback = vi.fn();
    const kernel = graph.kernel(DEFAULT_PATHFINDING_KERNEL, onFallback);
    expect(kernel.kernel).toBe("hierarchy");
    expect(routes(kernel, nodes)).toEqual(expected);
    expect(onFallback).not.toHaveBeenCalled();
  });

  const twins: [PathfindingKernel, PathfindingKernel][] = [
    ["hierarchy", "hierarchy-typescript"],
    ["blood", "typescript"],
  ];
  for (const [name, twin] of twins) {
    it(`goes from ${name} to ${twin} when the module is missing or invalid, saying so once`, () => {
      const junk = path.join(os.tmpdir(), `kernel-${process.pid}.wasm`);
      fs.writeFileSync(junk, "not a module");
      try {
        for (const wasmPath of ["/nowhere/kernel.wasm", junk]) {
          const onFallback = vi.fn();
          const kernel = graph.kernel(name, onFallback, wasmPath);
          expect(kernel.kernel).toBe(twin);
          expect(routes(kernel, nodes)).toEqual(expected);
          expect(onFallback).toHaveBeenCalledExactlyOnceWith(
            expect.stringContaining("could not load")
          );
        }
      } finally {
        fs.rmSync(junk);
      }
    });
  }

  it("answers the request the hierarchy search trapped on, and every later one, with TypeScript", () => {
    const onFallback = vi.fn();
    const kernel = graph.kernel("hierarchy", onFallback);
    const some = nodes.slice(0, nodes.length >> 1);
    expect(routes(kernel, some)).toEqual(routes(graph.kernel("typescript"), some));
    // An arc leading past the last state: the search traps on it halfway, with
    // some of its distances already written.
    const start = expected.findIndex((r) => (r?.edges.length ?? 0) > 2);
    const heads = kernel["hierarchy"]!["blood"]!.heads;
    const saved = heads.slice();
    heads.fill(kernel.graph.edgeCount + 1000);
    const trapped = kernel.findRoute(start, nodes.length - 1 - start);
    heads.set(saved);
    expect(trapped).toEqual(expected[start]);
    expect(kernel.kernel).toBe("hierarchy-typescript");
    expect(onFallback).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("trapped"));
    expect(routes(kernel, nodes)).toEqual(expected);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it("answers the request that trapped, and every later one, with TypeScript", () => {
    const onFallback = vi.fn();
    const kernel = graph.kernel("blood", onFallback);
    // Point one turn past the end of the edge table: the kernel's bounds check
    // traps on it, while the TypeScript search sees an unusable edge.
    const flat = kernel["flat"]!;
    const start = expected.findIndex((r) => (r?.edges.length ?? 0) > 2);
    const saved = flat.turnI.slice();
    for (let t = 0; t < graph.roads.turnCount; t++) flat.turnI[t * 4 + 2] = flat.edgeCount + 1000;
    expect(kernel.findRoute(start, nodes.length - 1 - start)).toBeNull();
    expect(kernel.kernel).toBe("typescript");
    expect(onFallback).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("trapped"));

    flat.turnI.set(saved);
    expect(routes(kernel, nodes)).toEqual(expected);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });
});

describe("RouteKernel requests", () => {
  for (const name of PATHFINDING_KERNELS) {
    describe(name, () => {
      const graph = new WorkerGraph(fixture, { landmarkCount: 4 });
      const nodes = graph.nodeIds.map((_, i) => i);
      const kernel = graph.kernel(name);

      it("handles a zero-length trip and an arrival somewhere else", () => {
        expect(kernel.findRoute(0, 0)).toEqual({ edges: [], distance: 0 });
        const elsewhere = graph.edges.findIndex((edge) => edge.end.id !== graph.nodeIds[0]);
        expect(kernel.findRoute(0, 9, undefined, undefined, elsewhere)).toEqual(
          kernel.findRoute(0, 9)
        );
      });

      // Only A* numbers its searches.
      it.skipIf(usesHierarchy(name))("restarts search numbering before the marks overflow", () => {
        const flat = kernel["flat"]!;
        const before = routes(kernel, nodes);
        flat.search = MAX_SEARCH - 3;
        expect(routes(kernel, nodes)).toEqual(before);
        expect(flat.search).toBeLessThan(nodes.length);
      });
    });
  }

  it("keeps the edge record at the size the Blood struct has", () => {
    const { roads } = new WorkerGraph(fixture);
    const graph = new FlatGraph(roads, null);
    expect(graph.edgeF.byteLength).toBe((graph.edgeCount + 1) * EDGE_BYTES);
  });
});

describe("straight-line heuristic", () => {
  it("never exceeds the great-circle distance, and barely undercuts it", () => {
    const points: [number, number][] = [
      [-1.2921, 36.8219],
      [-1.3032, 36.7073],
      [45.4642, 9.19],
      [40.7128, -74.006],
      [-1.2921, 36.822],
    ];
    for (const a of points) {
      for (const b of points) {
        const [ax, ay, az] = spherePoint(a[0], a[1], EARTH_RADIUS_KM);
        const [bx, by, bz] = spherePoint(b[0], b[1], EARTH_RADIUS_KM);
        const straight = chord(ax - bx, ay - by, az - bz);
        const arc = calculateDistance(a, b);
        expect(straight).toBeLessThanOrEqual(arc + 1e-9);
        if (arc < 100) expect(straight).toBeGreaterThan(arc * (1 - 2e-5) - 1e-9);
      }
    }
  });
});

describe("NumericHeap ties", () => {
  it("pops equal keys in id order, whatever order they went in", () => {
    for (const order of [
      [5, 3, 8, 1, 9, 2, 7],
      [1, 2, 3, 5, 7, 8, 9],
      [9, 8, 7, 5, 3, 2, 1],
    ]) {
      const heap = new NumericHeap(2);
      for (const id of order) heap.push(id, 1.5);
      const popped: number[] = [];
      while (heap.size > 0) popped.push(heap.pop());
      expect(popped).toEqual([1, 2, 3, 5, 7, 8, 9]);
    }
  });
});

describe("the committed kernel binary", () => {
  const check = (root: string) =>
    execFileSync("node", [path.join(root, "scripts", "build-kernel.mjs"), "--check"], {
      encoding: "utf8",
      stdio: "pipe",
    });
  let copy: string;

  beforeEach(() => {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), "kernel-check-"));
    for (const dir of ["scripts", "kernel"]) fs.mkdirSync(path.join(copy, dir));
    for (const file of [
      "scripts/build-kernel.mjs",
      ...["package.blood", "cch.blood", "search.blood", "pathfinding.wasm", "kernel.json"].map(
        (name) => `kernel/${name}`
      ),
    ]) {
      fs.copyFileSync(path.join(simulatorRoot, file), path.join(copy, file));
    }
  });
  afterEach(() => fs.rmSync(copy, { recursive: true }));

  it("was built from the committed sources by the pinned compiler", () => {
    expect(check(simulatorRoot)).toContain("is current");
  });

  it("is reported stale after a source edit or a swapped binary", () => {
    expect(check(copy)).toContain("is current");
    fs.appendFileSync(path.join(copy, "kernel", "pathfinding.wasm"), "x");
    expect(() => check(copy)).toThrow(/not the binary/);
    fs.appendFileSync(path.join(copy, "kernel", "search.blood"), "// edit\n");
    expect(() => check(copy)).toThrow(/changed since/);
  });

  it("is next to the worker bundle, byte for byte", () => {
    const bundled = path.join(simulatorRoot, "dist", "workers", "pathfinding-kernel.wasm");
    const committed = path.join(simulatorRoot, "kernel", "pathfinding.wasm");
    expect(fs.readFileSync(bundled).equals(fs.readFileSync(committed))).toBe(true);
  });
});
