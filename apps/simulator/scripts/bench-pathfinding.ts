/**
 * Races the A* implementations on the same random requests over a real network:
 *
 *   npm run bench:pathfinding -w @moveet/simulator -- <network.geojson> \
 *     [--queries 3000] [--rounds 3] [--only object,typescript,blood]
 *
 *  - object      the object-graph search of the main thread (PathfindingEngine)
 *  - typescript  the packed-graph worker kernel, TypeScript
 *  - blood       the packed-graph worker kernel, WebAssembly
 *
 * Every measurement is one fresh process running one implementation, so none of
 * them inherits another's heap, caches or JIT state; rounds interleave them. The
 * first tenth of the requests is run once as warm-up. Per request the fastest
 * round counts, which filters out most of what other programs on the machine
 * cost. It fails if the implementations do not all return the same routes.
 */

import { execFileSync } from "child_process";
import { createHash } from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import type { FlatGraph } from "../src/modules/pathfinding/flatGraph";
import { DEFAULT_LANDMARK_COUNT } from "../src/modules/pathfinding/landmarks";
import { RouteKernel } from "../src/modules/pathfinding/routeKernel";
import { RoadNetwork } from "../src/modules/RoadNetwork";
import { mulberry32 } from "../src/utils/rng";

const IMPLEMENTATIONS = ["object", "typescript", "blood"] as const;
type Implementation = (typeof IMPLEMENTATIONS)[number];

interface Sample {
  /** Milliseconds per request. */
  times: number[];
  cpuMs: number;
  expanded: number;
  routes: string;
  /** Memory held once the graph is built and garbage collected (MB). */
  memoryMb: number;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const SEED = 20260725;

type Find = (start: number, end: number) => { edges: number[]; expanded: number } | null;

interface Loaded {
  nodes: number;
  find: Find;
  /** WebAssembly memory in use, which Node's own accounting leaves out. */
  wasmBytes?: number;
}

function load(name: Implementation, file: string): Loaded {
  const network = new RoadNetwork(file, { landmarkCount: DEFAULT_LANDMARK_COUNT, maxSize: 1 });
  if (name === "object") {
    const nodes = [...network["nodes"].values()];
    return {
      nodes: nodes.length,
      find: (start, end) => {
        const route = network.findRoute(nodes[start], nodes[end]);
        const edges = route?.edges.map((edge) => network.edgeIndexOf(edge));
        return edges ? { edges, expanded: network.lastExpandedNodes } : null;
      },
    };
  }
  // Only the tables stay: the graph they were written from is garbage from here on.
  const kernel = new RouteKernel(network["pathfinding"].getRoadTables(), {
    kernel: name,
    wasmPath: path.join(here, "..", "kernel", "pathfinding.wasm"),
    speedProfileRatio: null,
    onFallback: (reason) => {
      throw new Error(`the ${name} kernel is not running: ${reason}`);
    },
  });
  return {
    nodes: kernel.graph.nodeCount,
    wasmBytes: name === "blood" ? (kernel.graph as FlatGraph).offsets.total : 0,
    find: (start, end) => {
      const route = kernel.findRoute(start, end);
      return route && { edges: route.edges, expanded: kernel.expanded };
    },
  };
}

/** Child process: one implementation, one pass over the requests. */
function measure(name: Implementation, file: string, queries: number): Sample {
  const { nodes, find, wasmBytes = 0 } = load(name, file);
  const random = mulberry32(SEED);
  const pick = () => Math.floor(random.next() * nodes);
  const requests = Array.from({ length: queries }, () => [pick(), pick()] as const);
  for (const [start, end] of requests.slice(0, Math.ceil(queries / 10))) find(start, end);
  globalThis.gc?.();
  const memory = process.memoryUsage();

  const times: number[] = [];
  const hash = createHash("sha256");
  let expanded = 0;
  const cpu = process.cpuUsage();
  for (const [start, end] of requests) {
    const from = performance.now();
    const route = find(start, end);
    times.push(performance.now() - from);
    expanded += route?.expanded ?? 0;
    hash.update(route ? route.edges.join(">") : "none").update("\n");
  }
  const used = process.cpuUsage(cpu);
  return {
    times,
    cpuMs: (used.user + used.system) / 1000,
    expanded,
    routes: hash.digest("hex"),
    memoryMb: (memory.heapUsed + memory.external + wasmBytes) / 1e6,
  };
}

const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
};
const file = args[0];
if (!file || file.startsWith("--")) {
  console.error(
    "usage: bench-pathfinding <network.geojson> [--queries N] [--rounds N] [--only a,b]"
  );
  process.exit(2);
}
const queries = Number(option("queries", "3000"));
const child = option("child", "");

if (child) {
  process.stdout.write(`\n@@${JSON.stringify(measure(child as Implementation, file, queries))}`);
} else {
  const rounds = Number(option("rounds", "3"));
  const names = option("only", IMPLEMENTATIONS.join(",")).split(",") as Implementation[];
  const samples = new Map<Implementation, Sample[]>(names.map((name) => [name, []]));
  for (let round = 0; round < rounds; round++) {
    for (const name of names) {
      const output = execFileSync(
        process.execPath,
        [
          ...["--expose-gc", "--max-old-space-size=8192", ...process.execArgv],
          ...[fileURLToPath(import.meta.url), path.resolve(file)],
          ...["--queries", String(queries), "--child", name],
        ],
        { encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, LOG_LEVEL: "warn" } }
      );
      samples.get(name)!.push(JSON.parse(output.slice(output.lastIndexOf("\n@@") + 3)));
    }
  }

  const rows = names.map((name) => {
    const runs = samples.get(name)!;
    const best = runs[0].times.map((_, q) => Math.min(...runs.map((r) => r.times[q])));
    const sorted = best.toSorted((a, b) => a - b);
    const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
    return {
      kernel: name,
      "median ms": Number(at(0.5).toFixed(2)),
      "p95 ms": Number(at(0.95).toFixed(2)),
      "mean ms": Number((best.reduce((a, b) => a + b, 0) / best.length).toFixed(2)),
      "best round CPU s": Number((Math.min(...runs.map((r) => r.cpuMs)) / 1000).toFixed(2)),
      "expanded/request": Math.round(runs[0].expanded / queries),
      "graph MB": Math.round(runs[0].memoryMb),
    };
  });
  console.table(rows);
  const digests = new Set([...samples.values()].flat().map((s) => s.routes));
  if (digests.size !== 1) {
    console.error("The implementations returned DIFFERENT routes.");
    process.exit(1);
  }
  console.log(`${queries} requests, ${rounds} rounds, identical routes everywhere.`);
}
