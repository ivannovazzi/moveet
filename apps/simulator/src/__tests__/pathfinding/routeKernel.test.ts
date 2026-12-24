import { execFileSync } from "child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { EDGE_BYTES, MAX_SEARCH } from "../../modules/pathfinding/flatGraph";
import { chord, EARTH_RADIUS_KM, spherePoint } from "../../modules/pathfinding/geo";
import { NumericHeap } from "../../modules/pathfinding/heap";
import { PATHFINDING_KERNELS } from "../../modules/pathfinding/routeKernel";
import { calculateDistance } from "../../utils/helpers";
import { buildGraph, createRouteKernel } from "../../workers/pathfinding-worker";

const simulatorRoot = path.join(__dirname, "..", "..", "..");
const fixture = path.join(__dirname, "..", "fixtures", "integration-network.geojson");

/** Every route between a spread of nodes, for comparing kernels. */
function routes(kernel: ReturnType<typeof createRouteKernel>, ids: string[]) {
  return ids.map((id, i) => kernel.findRoute(id, ids[ids.length - 1 - i]));
}

describe("RouteKernel fallback", () => {
  const nodes = buildGraph(fixture, 4);
  const ids = [...nodes.keys()];
  const expected = routes(createRouteKernel(nodes, "typescript"), ids);

  it("runs Blood by default, without a fallback", () => {
    const onFallback = vi.fn();
    const kernel = createRouteKernel(nodes, undefined, onFallback);
    expect(kernel.kernel).toBe("blood");
    expect(routes(kernel, ids)).toEqual(expected);
    expect(onFallback).not.toHaveBeenCalled();
  });

  it("uses TypeScript when the module is missing or invalid, saying so once", () => {
    const junk = path.join(os.tmpdir(), `kernel-${process.pid}.wasm`);
    fs.writeFileSync(junk, "not a module");
    try {
      for (const wasmPath of ["/nowhere/kernel.wasm", junk]) {
        const onFallback = vi.fn();
        const kernel = createRouteKernel(nodes, "blood", onFallback, wasmPath);
        expect(kernel.kernel).toBe("typescript");
        expect(routes(kernel, ids)).toEqual(expected);
        expect(onFallback).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining("could not load")
        );
      }
    } finally {
      fs.rmSync(junk);
    }
  });

  it("answers the request that trapped, and every later one, with TypeScript", () => {
    const onFallback = vi.fn();
    const kernel = createRouteKernel(nodes, "blood", onFallback);
    // Point one turn past the end of the edge table: the kernel's bounds check
    // traps on it, while the TypeScript search sees an unusable edge.
    const { graph } = kernel;
    const start = expected.findIndex((r) => (r?.edgeIds.length ?? 0) > 2);
    const saved = graph.turnI.slice();
    for (let t = 0; t < graph.turnCount; t++) graph.turnI[t * 4 + 2] = graph.edgeCount + 1000;
    expect(kernel.findRoute(ids[start], ids[ids.length - 1 - start])).toBeNull();
    expect(kernel.kernel).toBe("typescript");
    expect(onFallback).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("trapped"));

    graph.turnI.set(saved);
    expect(routes(kernel, ids)).toEqual(expected);
    expect(onFallback).toHaveBeenCalledTimes(1);
  });
});

describe("RouteKernel requests", () => {
  for (const name of PATHFINDING_KERNELS) {
    describe(name, () => {
      const nodes = buildGraph(fixture, 4);
      const ids = [...nodes.keys()];
      const kernel = createRouteKernel(nodes, name);

      it("handles unknown nodes, a zero-length trip and unknown edge ids", () => {
        expect(kernel.findRoute(ids[0], "1.0000000,1.0000000")).toBeNull();
        expect(kernel.findRoute("nowhere", ids[0])).toBeNull();
        expect(kernel.findRoute(ids[0], ids[0])).toEqual({ edgeIds: [], distance: 0 });
        const plain = kernel.findRoute(ids[0], ids[9]);
        const unknown = { nonsense: 0, [`${ids[0]}-elsewhere`]: 0 };
        const arrival = { edgeId: "nonsense", startId: ids[3] };
        expect(kernel.findRoute(ids[0], ids[9], unknown, undefined, arrival)).toEqual(plain);
      });

      it("restarts search numbering before the marks overflow", () => {
        const before = routes(kernel, ids);
        kernel.graph.search = MAX_SEARCH - 3;
        expect(routes(kernel, ids)).toEqual(before);
        expect(kernel.graph.search).toBeLessThan(ids.length);
      });
    });
  }

  it("keeps the edge record at the size the Blood struct has", () => {
    const { graph } = createRouteKernel(buildGraph(fixture, 0), "typescript");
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
      ...["package.blood", "search.blood", "pathfinding.wasm", "kernel.json"].map(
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
