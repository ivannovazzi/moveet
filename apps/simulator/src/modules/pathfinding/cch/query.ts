/**
 * The search over a {@link CchMetric}: `cchQuery` is the TypeScript twin of
 * `kernel/cch.blood` and must stay in step with it (same order, same
 * arithmetic, first of equally cheap ways wins), so that both give one route.
 */

import type { RoadGraph } from "../roadGraph";
import { NODE_BITS, NODE_MASK } from "../roadTables";
import { arcBetween, type CchMetric, type CchTables } from "./cch";

/** Working memory of a search. Distances are Infinity between searches. */
export interface CchScratch {
  /** Cost from the start and to the target, per state. */
  from: Float64Array;
  to: Float64Array;
  /** Arc each of those was reached over, or -1 at an end. */
  fromArc: Int32Array;
  toArc: Int32Array;
  /** Ranks to walk up from: the starts, then the targets. */
  ends: Int32Array;
}

/** Meeting state of the cheapest route (-1: none) and the states visited. */
export interface CchOutcome {
  meet: number;
  visited: number;
}

export type CchSearch = (metric: CchMetric, scratch: CchScratch, ends: number) => CchOutcome;

export function createScratch({ stateCount: states, maxEnds }: CchTables): CchScratch {
  return {
    from: new Float64Array(states).fill(Infinity),
    to: new Float64Array(states).fill(Infinity),
    fromArc: new Int32Array(states),
    toArc: new Int32Array(states),
    ends: new Int32Array(maxEnds),
  };
}

export const cchQuery: CchSearch = (metric, scratch, ends) => {
  const { up, down } = metric;
  const { first, head } = metric.tables;
  const { from, to, fromArc, toArc, ends: at } = scratch;
  let best = Infinity;
  let meet = -1;
  let visited = 0;
  for (;;) {
    // The lowest state any of the walks is at; walks that met go on as one.
    let v = 0x7fffffff;
    for (let i = 0; i < ends; i++) if (at[i] < v) v = at[i];
    if (v === 0x7fffffff) break;
    const begin = first[v];
    const end = first[v + 1];
    const parent = begin < end ? head[begin] : 0x7fffffff;
    for (let i = 0; i < ends; i++) if (at[i] === v) at[i] = parent;
    visited++;

    const f = from[v];
    const b = to[v];
    from[v] = Infinity;
    to[v] = Infinity;
    if (f + b < best) {
      best = f + b;
      meet = v;
    }
    if (f < best) {
      for (let a = begin; a < end; a++) {
        const cost = f + up[a];
        const w = head[a];
        if (cost < from[w]) {
          from[w] = cost;
          fromArc[w] = a;
        }
      }
    }
    if (b < best) {
      for (let a = begin; a < end; a++) {
        const cost = b + down[a];
        const w = head[a];
        if (cost < to[w]) {
          to[w] = cost;
          toArc[w] = a;
        }
      }
    }
  }
  return { meet, visited };
};

/** Route searches on one graph; the counterpart of `RouteKernel` for a hierarchy. */
export class CchRouter {
  visited = 0;
  private readonly intoFirst: Int32Array;
  private readonly intoEdge: Int32Array;

  constructor(
    private readonly graph: RoadGraph,
    private readonly tables: CchTables,
    private readonly scratch: CchScratch = createScratch(tables),
    private search: CchSearch = cchQuery
  ) {
    // Edges into each node: every one of them is a way to have arrived.
    const { edgeCount, nodeCount, edgeEnd } = graph.roads;
    this.intoFirst = new Int32Array(nodeCount + 1);
    this.intoEdge = new Int32Array(edgeCount);
    for (const end of edgeEnd) this.intoFirst[(end & NODE_MASK) + 1]++;
    for (let v = 0; v < nodeCount; v++) this.intoFirst[v + 1] += this.intoFirst[v];
    const put = this.intoFirst.slice(0, nodeCount);
    for (let e = 0; e < edgeCount; e++) this.intoEdge[put[edgeEnd[e] & NODE_MASK]++] = e;
  }

  /** Whether searches run in something other than TypeScript. */
  get usesBlood(): boolean {
    return this.search !== cchQuery;
  }

  /**
   * Goes on with the TypeScript search over the same memory. False when that is
   * the one in use already.
   */
  useTypeScript(): boolean {
    if (this.search === cchQuery) return false;
    this.search = cchQuery;
    // A search that trapped leaves its distances behind.
    this.scratch.from.fill(Infinity);
    this.scratch.to.fill(Infinity);
    return true;
  }

  /** Edge indices of the cheapest route between two different nodes, or null. */
  route(metric: CchMetric, start: number, target: number, arrival = -1): number[] | null {
    const { graph, scratch } = this;
    const { rankOf, edgeAt, tail } = this.tables;
    const { from, to, fromArc, toArc, ends } = scratch;
    const { firstEdge, edgeEnd } = graph.roads;
    let count = 0;
    const begin = (e: number, cost: number) => {
      if (cost === Infinity) return;
      const v = rankOf[e];
      from[v] = cost;
      fromArc[v] = -1;
      ends[count++] = v;
    };
    if (arrival >= 0) begin(arrival, 0);
    else {
      for (let e = firstEdge[start]; e < firstEdge[start + 1]; e++) {
        const banned =
          metric.mask !== 0 && ((metric.mask >>> (edgeEnd[e] >>> NODE_BITS)) & 1) !== 0;
        if (!banned) begin(e, graph.cost[e]);
      }
    }
    if (count === 0) return null;
    for (let i = this.intoFirst[target]; i < this.intoFirst[target + 1]; i++) {
      const v = rankOf[this.intoEdge[i]];
      to[v] = 0;
      toArc[v] = -1;
      ends[count++] = v;
    }
    const { meet, visited } = this.search(metric, scratch, count);
    this.visited = visited;
    if (meet < 0) return null;

    const climbed: number[] = [];
    let v = meet;
    for (let a = fromArc[v]; a !== -1; a = fromArc[v]) {
      climbed.push(a);
      v = tail[a];
    }
    const route = arrival >= 0 ? [] : [edgeAt[v]];
    for (let i = climbed.length - 1; i >= 0; i--) this.unpack(metric, climbed[i], true, route);
    v = meet;
    for (let a = toArc[v]; a !== -1; a = toArc[v]) {
      this.unpack(metric, a, false, route);
      v = tail[a];
    }
    return route;
  }

  /** Appends the edges an arc stands for, without the one it starts on. */
  private unpack(metric: CchMetric, arc: number, upward: boolean, route: number[]): void {
    const { tables } = this;
    const { tail, head, edgeAt } = tables;
    const { midUp, midDown } = metric;
    // Arc number doubled, plus one when it is taken downwards.
    const stack = [arc * 2 + (upward ? 0 : 1)];
    for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
      const a = item >> 1;
      const isUp = (item & 1) === 0;
      const low = tail[a];
      const high = head[a];
      const via = isUp ? midUp[a] : midDown[a];
      if (via < 0) {
        route.push(edgeAt[isUp ? high : low]);
        continue;
      }
      const [origin, goal] = isUp ? [low, high] : [high, low];
      stack.push(arcBetween(tables, via, goal) * 2);
      stack.push(arcBetween(tables, via, origin) * 2 + 1);
    }
  }
}
