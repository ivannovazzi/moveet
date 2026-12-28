/**
 * Compares the contraction hierarchy with the A* kernel on a real map:
 *
 *   npm run bench:hierarchy -w @moveet/simulator -- <network.geojson> [requests per check]
 *
 * It first checks that both find equally cheap routes, before and after closures,
 * slowdowns, a weather change and for vehicles barred from residential roads, and
 * fails if they do not. Then it times both on the same requests, and the phases of
 * the preparation.
 */

import path from "path";
import { fileURLToPath } from "url";
import { loadBloodCch } from "../src/modules/pathfinding/cch/bloodQuery";
import { CchMetric, contract } from "../src/modules/pathfinding/cch/cch";
import { contractionOrder } from "../src/modules/pathfinding/cch/order";
import { CchRouter } from "../src/modules/pathfinding/cch/query";
import type { FlatGraph } from "../src/modules/pathfinding/flatGraph";
import { NODE_MASK } from "../src/modules/pathfinding/roadTables";
import { RouteKernel } from "../src/modules/pathfinding/routeKernel";
import { RoadNetwork } from "../src/modules/RoadNetwork";
import { mulberry32 } from "../src/utils/rng";

const [file, count = "2000"] = process.argv.slice(2);
if (!file) {
  console.error("usage: bench-cch <network.geojson> [requests per check]");
  process.exit(2);
}
const requests = Number(count);
const wasm = path.join(path.dirname(fileURLToPath(import.meta.url)), "../kernel/pathfinding.wasm");

function timed<T>(work: () => T): [result: T, ms: number] {
  const start = performance.now();
  const result = work();
  return [result, performance.now() - start];
}
const quantile = (values: number[], p: number) =>
  values.toSorted((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))];

const network = new RoadNetwork(file, { landmarkCount: 8 });
const [roads, packMs] = timed(() => network["pathfinding"].getRoadTables());
const astar = new RouteKernel(roads, {
  kernel: "blood",
  wasmPath: wasm,
  speedProfileRatio: null,
  onFallback: (reason) => {
    throw new Error(reason);
  },
});
const graph = astar.graph as FlatGraph;
const [order, orderMs] = timed(() => contractionOrder(roads));
const [tables, contractMs] = timed(() => contract(roads, order));
const blood = loadBloodCch(wasm, tables, 2);
const metric = new CchMetric(graph, tables, 0, blood.prices[0]);
const typescript = new CchRouter(graph, tables);
const webAssembly = new CchRouter(graph, tables, blood.scratch, blood.search);

const { next } = mulberry32(20261228);
const pick = (size: number) => Math.floor(next() * size);
const endOf = (edge: number) => roads.edgeEnd[edge] & NODE_MASK;

function searchAstar(start: number, target: number, arrival: number, mask: number) {
  graph.beginSearch(target);
  // The private entry point, because findRoute clears the incidents set here.
  const last = astar["run"](graph, start, target, arrival, mask);
  if (last < 0) return null;
  const route: number[] = [];
  for (let e = last; e !== -1; e = graph.edgeI[e * 8 + 5]) route.push(e);
  return route.reverse();
}

function costOf(route: number[], arrival: number): number {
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

const checks = { compared: 0, unreachable: 0, sameRoute: 0, equallyCheap: 0, wrong: 0 };
function check(against: CchMetric): void {
  for (let i = 0; i < requests; i++) {
    const arrival = i % 2 === 0 ? pick(graph.edgeCount) : -1;
    const start = arrival >= 0 ? endOf(arrival) : pick(graph.nodeCount);
    const target = pick(graph.nodeCount);
    if (start === target) continue;
    const expected = searchAstar(start, target, arrival, against.mask);
    const route = webAssembly.route(against, start, target, arrival);
    const twin = typescript.route(against, start, target, arrival);
    checks.compared++;
    if (route?.join() !== twin?.join() || !route !== !expected) checks.wrong++;
    else if (!route || !expected) checks.unreachable++;
    else if (route.join() === expected.join()) checks.sameRoute++;
    else {
      const cost = costOf(expected, arrival);
      if (Math.abs(costOf(route, arrival) - cost) < cost * 1e-9) checks.equallyCheap++;
      else checks.wrong++;
    }
  }
}

check(metric);
const closed: number[] = [];
const refreshMs: number[] = [];
while (closed.length < 200) {
  // Closures on roads that routes really use, which touch the most shortcuts.
  const start = pick(graph.nodeCount);
  const target = pick(graph.nodeCount);
  const route = start === target ? null : searchAstar(start, target, -1, 0);
  if (!route) continue;
  const edge = route[pick(route.length)];
  graph.setIncident(edge, closed.length % 4 === 0 ? 0.3 : 0);
  closed.push(edge);
  refreshMs.push(timed(() => metric.update([edge]))[1]);
}
check(metric);
graph.clearIncidents();
const [, reopenMs] = timed(() => metric.update(new Set(closed)));
check(metric);
graph.setWeatherFactor(0.7);
metric.customize();
check(metric);
graph.setWeatherFactor(1);
const fullMs = Array.from({ length: 9 }, () => timed(() => metric.customize())[1]);
const barred = graph.highwayMask(["residential"]);
check(new CchMetric(graph, tables, barred, blood.prices[1]));

const megabytes = (arrays: object) =>
  Object.values(arrays).reduce((sum, array) => sum + (array?.byteLength ?? 0), 0) / 1e6;
const pairs = Array.from({ length: 5_000 }, () => [pick(graph.nodeCount), pick(graph.nodeCount)]);
const race = (find: (start: number, target: number) => unknown, few: number[][]) => {
  for (const [start, target] of few.slice(0, few.length / 4)) find(start, target);
  const [, ms] = timed(() => {
    for (const [start, target] of few) if (start !== target) find(start, target);
  });
  return (ms / few.length) * 1000;
};
let visited = 0;
for (const [start, target] of pairs) {
  if (start !== target) webAssembly.route(metric, start, target);
  visited += webAssembly.visited;
}
const perQuery = { astar: [] as number[], typescript: [] as number[], blood: [] as number[] };
for (let round = 0; round < 5; round++) {
  perQuery.astar.push(race((s, t) => searchAstar(s, t, -1, 0), pairs.slice(0, 300)));
  perQuery.typescript.push(race((s, t) => typescript.route(metric, s, t), pairs));
  perQuery.blood.push(race((s, t) => webAssembly.route(metric, s, t), pairs));
}
console.log(
  JSON.stringify({
    states: graph.edgeCount,
    arcs: tables.arcCount,
    packMs,
    orderMs,
    contractMs,
    fullRefreshMs: quantile(fullMs, 0.5),
    closureRefreshMs: { median: quantile(refreshMs, 0.5), max: quantile(refreshMs, 1) },
    reopen200Ms: reopenMs,
    microsecondsPerRoute: Object.fromEntries(
      Object.entries(perQuery).map(([name, values]) => [name, quantile(values, 0.5)])
    ),
    statesVisitedPerRoute: Math.round(visited / pairs.length),
    megabytes: {
      roads: megabytes(roads),
      astarGraph: graph.offsets.total / 1e6,
      hierarchy: megabytes(tables),
      perMetric: megabytes(metric),
      working: (graph.edgeCount * 24) / 1e6,
    },
    checks,
  })
);
if (checks.wrong > 0) process.exit(1);
