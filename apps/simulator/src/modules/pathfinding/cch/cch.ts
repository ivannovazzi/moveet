/**
 * A customizable contraction hierarchy over a {@link RoadGraph}, which is what
 * the pathfinding workers search by default (see {@link "./hierarchyRoutes"}).
 *
 * Three phases, the first two in TypeScript:
 *
 *  1. {@link contract}: contracts the states (arrived at the end of a road
 *     edge) in {@link contractionOrder} and records every shortcut that could
 *     ever be needed. Depends on the roads and turns only, never on costs, so one
 *     worker does it and the others read the same arrays.
 *  2. {@link CchMetric}: prices the shortcuts for one set of edge costs. A few
 *     changed edges are refreshed on their own ({@link CchMetric.update}).
 *  3. {@link cchQuery} and `kernel/cch.blood`: the search, which only ever walks
 *     up the hierarchy from both ends.
 *
 * States are numbered by rank here: 0 is contracted first. An arc joins a state
 * to a higher one and has a cost each way. The cost of a move onto an edge is
 * the turn plus driving that edge, so a path costs what its moves add up to.
 */

import type { RoadGraph } from "../roadGraph";
import { NODE_BITS, NODE_MASK, type RoadTables, sharedInts, shareInts } from "../roadTables";
import { contractionOrder } from "./order";

/** The hierarchy of a map, in memory that threads can share. */
export interface CchTables {
  stateCount: number;
  arcCount: number;
  /** Edge index of each rank, and the reverse. */
  edgeAt: Int32Array;
  rankOf: Int32Array;
  /** Arcs going up from state `v` are `[first[v], first[v + 1])`, by rising head. */
  first: Int32Array;
  head: Int32Array;
  tail: Int32Array;
  /** The turn an arc stands for in each direction, or -1 for a pure shortcut. */
  turnUp: Int32Array;
  turnDown: Int32Array;
  /** Arcs coming up into `v` are `lowerArc[lowerFirst[v] ..]`, by rising tail. */
  lowerFirst: Int32Array;
  lowerArc: Int32Array;
  /** Arc of each turn (-1 for a turn onto the same edge). */
  arcOfTurn: Int32Array;
  /** Turns leading onto each edge. */
  intoFirst: Int32Array;
  into: Int32Array;
  /** The most places one search can start from and end at together. */
  maxEnds: number;
}

/** The arc from `low` up to `high`, or -1. */
export function arcBetween(
  { first, head }: Pick<CchTables, "first" | "head">,
  low: number,
  high: number
): number {
  let lo = first[low];
  let hi = first[low + 1] - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (head[mid] === high) return mid;
    if (head[mid] < high) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Contracts the edges of a map in the given order. */
export function contract(roads: RoadTables, order = contractionOrder(roads)): CchTables {
  const { edgeCount: n, turnCount, firstTurn, turnTo } = roads;
  const rankOf = sharedInts(n);
  for (let r = 0; r < n; r++) rankOf[order[r]] = r;

  // Turns by their lower end, then contraction from the bottom up.
  const start = new Int32Array(n + 1);
  const eachTurn = (visit: (turn: number, from: number, to: number) => void) => {
    for (let e = 0; e < n; e++) {
      for (let t = firstTurn[e]; t < firstTurn[e + 1]; t++) visit(t, rankOf[e], rankOf[turnTo[t]]);
    }
  };
  eachTurn((_, a, b) => {
    if (a !== b) start[Math.min(a, b) + 1]++;
  });
  for (let v = 0; v < n; v++) start[v + 1] += start[v];
  const upper = new Int32Array(turnCount);
  const cursor = start.slice(0, n);
  eachTurn((_, a, b) => {
    if (a !== b) upper[cursor[Math.min(a, b)]++] = Math.max(a, b);
  });

  const first = sharedInts(n + 1);
  let heads = new Int32Array(Math.max(16, turnCount * 3));
  let arcCount = 0;
  const seen = new Int32Array(n).fill(-1);
  const child = new Int32Array(n).fill(-1);
  const sibling = new Int32Array(n).fill(-1);
  for (let v = 0; v < n; v++) {
    const from = arcCount;
    first[v] = from;
    const add = (w: number) => {
      if (w === v || seen[w] === v) return;
      seen[w] = v;
      if (arcCount === heads.length) {
        const larger = new Int32Array(heads.length * 2);
        larger.set(heads);
        heads = larger;
      }
      heads[arcCount++] = w;
    };
    for (let i = start[v]; i < start[v + 1]; i++) add(upper[i]);
    for (let c = child[v]; c !== -1; c = sibling[c]) {
      for (let a = first[c]; a < first[c + 1]; a++) add(heads[a]);
    }
    first[v + 1] = arcCount;
    if (arcCount === from) continue;
    heads.subarray(from, arcCount).sort();
    const parent = heads[from];
    sibling[v] = child[parent];
    child[parent] = v;
  }
  const head = shareInts(heads.subarray(0, arcCount));
  const tail = sharedInts(arcCount);
  const lowerFirst = sharedInts(n + 1);
  for (let v = 0; v < n; v++) {
    tail.fill(v, first[v], first[v + 1]);
    for (let a = first[v]; a < first[v + 1]; a++) lowerFirst[head[a] + 1]++;
  }
  for (let v = 0; v < n; v++) lowerFirst[v + 1] += lowerFirst[v];
  const lowerArc = sharedInts(arcCount);
  const fill = Int32Array.from(lowerFirst.subarray(0, n));
  for (let a = 0; a < arcCount; a++) lowerArc[fill[head[a]]++] = a;

  const intoFirst = sharedInts(n + 1);
  const into = sharedInts(turnCount);
  for (const to of turnTo) intoFirst[to + 1]++;
  for (let e = 0; e < n; e++) intoFirst[e + 1] += intoFirst[e];
  const put = Int32Array.from(intoFirst.subarray(0, n));
  for (let t = 0; t < turnCount; t++) into[put[turnTo[t]]++] = t;

  const arriving = new Int32Array(roads.nodeCount);
  for (const end of roads.edgeEnd) arriving[end & NODE_MASK]++;
  let mostIn = 0;
  let mostOut = 1;
  for (let v = 0; v < roads.nodeCount; v++) {
    mostIn = Math.max(mostIn, arriving[v]);
    mostOut = Math.max(mostOut, roads.firstEdge[v + 1] - roads.firstEdge[v]);
  }

  const turnUp = sharedInts(arcCount).fill(-1);
  const turnDown = sharedInts(arcCount).fill(-1);
  const arcOfTurn = sharedInts(turnCount).fill(-1);
  eachTurn((t, a, b) => {
    if (a === b) return;
    const arc = arcBetween({ first, head }, Math.min(a, b), Math.max(a, b));
    arcOfTurn[t] = arc;
    if (a < b) turnUp[arc] = t;
    else turnDown[arc] = t;
  });
  return {
    ...{ stateCount: n, arcCount, edgeAt: shareInts(order), rankOf, first, head, tail },
    ...{ turnUp, turnDown, lowerFirst, lowerArc, arcOfTurn, intoFirst, into },
    maxEnds: mostIn + mostOut,
  };
}

/** What going up and coming down each arc costs. */
export interface CchPrices {
  up: Float64Array;
  down: Float64Array;
}

export class CchMetric {
  readonly up: Float64Array;
  readonly down: Float64Array;
  /** The lower state a shortcut goes through, or -1 when it is a plain turn. */
  readonly midUp: Int32Array;
  readonly midDown: Int32Array;
  /** Arcs repriced by the last {@link update}. */
  touched = 0;
  private readonly queued: Uint8Array;

  constructor(
    readonly graph: RoadGraph,
    readonly tables: CchTables,
    /** Highway classes this metric may not use (`graph.highwayMask`). */
    public mask: number,
    arrays?: CchPrices
  ) {
    this.up = arrays?.up ?? new Float64Array(tables.arcCount);
    this.down = arrays?.down ?? new Float64Array(tables.arcCount);
    this.midUp = new Int32Array(tables.arcCount);
    this.midDown = new Int32Array(tables.arcCount);
    this.queued = new Uint8Array(tables.arcCount);
    this.customize();
  }

  private moveCost(turn: number): number {
    if (turn < 0) return Infinity;
    const { turnTo, turnCost, edgeEnd } = this.graph.roads;
    const onto = turnTo[turn];
    if (this.mask !== 0 && ((this.mask >>> (edgeEnd[onto] >>> NODE_BITS)) & 1) !== 0) {
      return Infinity;
    }
    return this.graph.cost[onto] + turnCost[turn];
  }

  /** Prices every arc from the graph's current edge costs, for the classes in `mask`. */
  customize(mask = this.mask): void {
    this.mask = mask;
    const { up, down, midUp, midDown } = this;
    const { first, head, stateCount, arcCount, turnUp, turnDown } = this.tables;
    for (let a = 0; a < arcCount; a++) {
      up[a] = this.moveCost(turnUp[a]);
      down[a] = this.moveCost(turnDown[a]);
    }
    midUp.fill(-1);
    midDown.fill(-1);
    for (let v = 0; v < stateCount; v++) {
      const end = first[v + 1];
      for (let i = first[v]; i < end; i++) {
        const intoV = down[i];
        const outOfV = up[i];
        if (intoV === Infinity && outOfV === Infinity) continue;
        // Both lists rise, and every head above `i` is also above head[i].
        let arc = first[head[i]];
        for (let j = i + 1; j < end; j++) {
          const to = head[j];
          while (head[arc] !== to) arc++;
          const there = intoV + up[j];
          if (there < up[arc]) {
            up[arc] = there;
            midUp[arc] = v;
          }
          const back = down[j] + outOfV;
          if (back < down[arc]) {
            down[arc] = back;
            midDown[arc] = v;
          }
        }
      }
    }
  }

  /** Reprices what depends on the given edges, whose cost has changed. */
  update(edges: Iterable<number>): void {
    const { up, down, midUp, midDown, queued } = this;
    const topo = this.tables;
    const { first, head, tail, lowerFirst, lowerArc } = topo;
    const heap: number[] = [];
    const queue = (arc: number) => {
      if (queued[arc]) return;
      queued[arc] = 1;
      pushMin(heap, arc);
    };
    for (const e of edges) {
      for (let i = topo.intoFirst[e]; i < topo.intoFirst[e + 1]; i++) {
        const arc = topo.arcOfTurn[topo.into[i]];
        if (arc >= 0) queue(arc);
      }
    }
    this.touched = 0;
    // Arc numbers rise with the lower end, so by the time an arc is repriced
    // everything it is made of has been.
    while (heap.length > 0) {
      const arc = popMin(heap);
      queued[arc] = 0;
      this.touched++;
      const x = tail[arc];
      const y = head[arc];
      let there = this.moveCost(topo.turnUp[arc]);
      let back = this.moveCost(topo.turnDown[arc]);
      let viaThere = -1;
      let viaBack = -1;
      let i = lowerFirst[x];
      let j = lowerFirst[y];
      const endX = lowerFirst[x + 1];
      const endY = lowerFirst[y + 1];
      while (i < endX && j < endY) {
        const toX = lowerArc[i];
        const toY = lowerArc[j];
        const v = tail[toX];
        const w = tail[toY];
        if (v < w) i++;
        else if (w < v) j++;
        else {
          const a = down[toX] + up[toY];
          if (a < there) {
            there = a;
            viaThere = v;
          }
          const b = down[toY] + up[toX];
          if (b < back) {
            back = b;
            viaBack = v;
          }
          i++;
          j++;
        }
      }
      const oldUp = up[arc];
      const oldDown = down[arc];
      up[arc] = there;
      down[arc] = back;
      midUp[arc] = viaThere;
      midDown[arc] = viaBack;
      if (there === oldUp && back === oldDown) continue;

      // x is the lowest corner of a triangle with y and every other head of x.
      for (let k = first[x]; k < first[x + 1]; k++) {
        const z = head[k];
        if (z === y) continue;
        const upper = z > y ? arcBetween(topo, y, z) : arcBetween(topo, z, y);
        // Cost y to z and z to y through x, before and after.
        const yz = z > y ? up[upper] : down[upper];
        const zy = z > y ? down[upper] : up[upper];
        if (
          (back !== oldDown && matters(yz, oldDown + up[k], back + up[k])) ||
          (there !== oldUp && matters(zy, down[k] + oldUp, down[k] + there))
        ) {
          queue(upper);
        }
      }
    }
  }
}

/**
 * Whether an arc priced at `price` has to be priced again when a way through a
 * lower state goes from `before` to `after`. A way that becomes exactly as cheap
 * counts: it can win the tie, and a refresh must end in the same state as pricing
 * everything again, or two workers could answer with different equal routes.
 */
function matters(price: number, before: number, after: number): boolean {
  return (after <= price && after !== Infinity) || (before === price && price !== Infinity);
}

function pushMin(heap: number[], value: number): void {
  let i = heap.length;
  heap.push(value);
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent] <= value) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = value;
}

function popMin(heap: number[]): number {
  const top = heap[0];
  const last = heap.pop() as number;
  const size = heap.length;
  if (size === 0) return top;
  let i = 0;
  for (;;) {
    let child = i * 2 + 1;
    if (child >= size) break;
    if (child + 1 < size && heap[child + 1] < heap[child]) child++;
    if (heap[child] >= last) break;
    heap[i] = heap[child];
    i = child;
  }
  heap[i] = last;
  return top;
}
