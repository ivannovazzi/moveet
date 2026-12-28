/**
 * The edge-based A* over a {@link FlatGraph}, in TypeScript: the twin of
 * `kernel/search.blood`.
 *
 * The two must stay in step (same relaxation order, same arithmetic, same heap
 * order), which is what makes their routes identical and not merely equally
 * cheap. This one is a kernel in its own right and also what a worker falls back
 * to when the WebAssembly one cannot be used.
 */

import { type FlatGraph, NODE_HEAD } from "./flatGraph";
import { NODE_BITS, NODE_MASK } from "./roadTables";

/** Result of one search; the route is read back through the `prev` links. */
export interface SearchOutcome {
  /** Final edge of the best route, or -1 when the target is unreachable. */
  last: number;
  /** Edges expanded (frontier entries taken that were not stale). */
  expanded: number;
}

/** One search over a graph already prepared with `graph.beginSearch(target)`. */
export type SearchFunction = (
  graph: FlatGraph,
  start: number,
  target: number,
  /** Edge the vehicle reaches `start` on, or -1: its turns are the first moves. */
  arrival: number,
  /** Highway classes this vehicle may not use (`graph.highwayMask`). */
  highwayMask: number
) => SearchOutcome;

export const flatSearch: SearchFunction = (graph, start, target, arrival, highwayMask) => {
  const { edgeF, edgeI, turnF, turnI, nodeF, nodeStride, rows } = graph;
  const { firstEdge } = graph.roads;
  const { heapKeys: keys, heapIds: ids, target: row, search } = graph;
  const reached = search * 2;
  const done = reached + 1;
  const columns = graph.landmarksActive ? rows : 0;
  const tx = row[2];
  const ty = row[3];
  const tz = row[4];
  let expanded = 0;

  // The frontier: a binary heap in keys/ids, plus the best new entry, held back.
  // On a road graph the edge just reached is often the next to expand (a bend
  // with one way on), and then it never touches the heap at all. Equal keys go
  // by edge index, so the order never depends on the shape of the heap.
  let size = 0;
  let heldKey = Infinity;
  let held = 0;

  const push = (key: number, id: number): void => {
    let i = size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const other = keys[parent];
      if (other < key || (other === key && ids[parent] <= id)) break;
      keys[i] = other;
      ids[i] = ids[parent];
      i = parent;
    }
    keys[i] = key;
    ids[i] = id;
  };

  /** Lower bound on the hours from node `n` to the target, cached per search. */
  const heuristic = (n: number): number => {
    const at = n * nodeStride;
    if (nodeF[at + 1] === search) return nodeF[at];
    const dx = nodeF[at + 2] - tx;
    const dy = nodeF[at + 3] - ty;
    const dz = nodeF[at + 4] - tz;
    let best = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const from = at + NODE_HEAD;
    const to = from + rows;
    for (let l = 0; l < columns; l++) {
      const a = row[NODE_HEAD + l] - nodeF[from + l];
      if (a > best) best = a;
      const b = nodeF[to + l] - row[NODE_HEAD + rows + l];
      if (b > best) best = b;
    }
    nodeF[at + 1] = search;
    nodeF[at] = best;
    return best;
  };

  /** Records a better way to reach edge `e` and queues it. */
  const reach = (e: number, cost: number, prev: number): void => {
    const at = e * 8;
    edgeI[at + 4] = reached;
    edgeF[e * 4 + 1] = cost;
    edgeI[at + 5] = prev;
    const key = cost + heuristic(edgeI[at + 6] & NODE_MASK);
    // Infinite: the landmarks prove this edge cannot lead to the target.
    if (key === Infinity) return;
    if (key < heldKey || (key === heldKey && e < held)) {
      if (heldKey !== Infinity) push(heldKey, held);
      heldKey = key;
      held = e;
    } else {
      push(key, e);
    }
  };

  const restricted = (e: number): boolean =>
    highwayMask !== 0 && ((highwayMask >>> (edgeI[e * 8 + 6] >>> NODE_BITS)) & 1) !== 0;

  if (arrival < 0) {
    for (let e = firstEdge[start]; e < firstEdge[start + 1]; e++) {
      const cost = edgeF[e * 4];
      if (cost !== Infinity && !restricted(e)) reach(e, cost, -1);
    }
  } else {
    for (let t = edgeI[arrival * 8 + 7]; t < edgeI[arrival * 8 + 15]; t++) {
      const e = turnI[t * 4 + 2];
      const cost = edgeF[e * 4] + turnF[t * 2];
      if (cost !== Infinity && !restricted(e)) reach(e, cost, -1);
    }
  }

  for (;;) {
    // Take the best entry. Unless that is the held one, `key`/`id` is then the
    // entry that fills the hole at the top of the heap.
    let current = held;
    let key = heldKey;
    let id = held;
    let fill = false;
    if (key !== Infinity) {
      heldKey = Infinity;
      if (size > 0 && (keys[0] < key || (keys[0] === key && ids[0] < id))) {
        current = ids[0];
        fill = true;
      }
    } else {
      if (size === 0) return { last: -1, expanded };
      current = ids[0];
      size--;
      key = keys[size];
      id = ids[size];
      fill = size > 0;
    }
    if (fill) {
      let i = 0;
      for (;;) {
        let child = i * 2 + 1;
        if (child >= size) break;
        let best = keys[child];
        if (child + 1 < size) {
          const other = keys[child + 1];
          if (other < best || (other === best && ids[child + 1] < ids[child])) {
            child++;
            best = other;
          }
        }
        if (key < best || (key === best && id <= ids[child])) break;
        keys[i] = best;
        ids[i] = ids[child];
        i = child;
      }
      keys[i] = key;
      ids[i] = id;
    }

    const at = current * 8;
    // Lazy deletion: a stale duplicate of an edge that is already expanded.
    if (edgeI[at + 4] === done) continue;
    expanded++;
    if ((edgeI[at + 6] & NODE_MASK) === target) return { last: current, expanded };
    edgeI[at + 4] = done;

    const g = edgeF[current * 4 + 1];
    const end = edgeI[at + 15];
    for (let t = edgeI[at + 7]; t < end; t++) {
      const e = turnI[t * 4 + 2];
      const mark = edgeI[e * 8 + 4];
      if (mark === done) continue;
      const cost = g + edgeF[e * 4] + turnF[t * 2];
      // Strictly better only: ties keep the predecessor found first.
      if (!(cost < (mark === reached ? edgeF[e * 4 + 1] : Infinity)) || restricted(e)) continue;
      reach(e, cost, current);
    }
  }
};
