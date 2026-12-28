/**
 * The contraction order for the customizable contraction hierarchy
 * ({@link "./cch"}): nested dissection by inertial flow.
 *
 * The hierarchy contracts states (arrived at the end of a road edge), so that
 * turn costs and turn bans are exact. Two states only touch when their edges
 * share a node. Cutting the road graph into two halves therefore separates the
 * states too: those of the cut roads go on top, and each half is cut again.
 */

import { EARTH_RADIUS_KM, spherePoint } from "../geo";
import { NODE_MASK, type RoadTables } from "../roadTables";

/** Share of a cell's nodes tied to each side of a cut, so that no side starves. */
const BALANCE = 0.25;

/** Directions a cell is swept in when looking for its smallest cut. */
const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

/** Marks of a node while a cut is looked for. Any other is the round that reached it. */
const FREE = 0;
const SINK = 1;
/** Of the source: counts as reached in every round. */
const SOURCE = 0x7fffffff;

/** Edge indices from the first contracted to the last. */
export function contractionOrder(roads: RoadTables): Int32Array {
  const n = roads.nodeCount;
  const m = roads.edgeCount;
  const { x, y } = plane(roads);

  // ── Roads: one link per pair of joined nodes, holding the edges between them ──
  const low = new Int32Array(m);
  const high = new Int32Array(m);
  for (let e = 0; e < m; e++) {
    const from = roads.edgeFrom[e];
    const to = roads.edgeEnd[e] & NODE_MASK;
    low[e] = Math.min(from, to);
    high[e] = Math.max(from, to);
  }
  const every = Int32Array.from({ length: m }, (_, e) => e);
  const byLink = sortedBy(low, n, sortedBy(high, n, every));
  const linkStart = new Int32Array(m + 1);
  const linkA = new Int32Array(m);
  const linkB = new Int32Array(m);
  let links = 0;
  for (let i = 0; i < m; i++) {
    const e = byLink[i];
    if (links > 0 && linkA[links - 1] === low[e] && linkB[links - 1] === high[e]) continue;
    linkStart[links] = i;
    linkA[links] = low[e];
    linkB[links] = high[e];
    links++;
  }
  linkStart[links] = m;

  // Roads at each node are `[first[v], last[v])`. As the map is cut up, those that
  // leave the cell are dropped, so a search never meets a node outside it.
  const first = new Int32Array(n + 1);
  for (let l = 0; l < links; l++) {
    first[linkA[l] + 1]++;
    if (linkB[l] !== linkA[l]) first[linkB[l] + 1]++;
  }
  for (let v = 0; v < n; v++) first[v + 1] += first[v];
  const last = first.slice(0, n);
  const adjacentNode = new Int32Array(first[n]);
  const adjacentLink = new Int32Array(first[n]);
  /** Where the same road is listed under its other end. */
  const twin = new Int32Array(first[n]);
  for (let l = 0; l < links; l++) {
    const a = last[linkA[l]]++;
    const b = linkB[l] === linkA[l] ? a : last[linkB[l]]++;
    adjacentNode[a] = linkB[l];
    adjacentNode[b] = linkA[l];
    adjacentLink[a] = adjacentLink[b] = l;
    twin[a] = b;
    twin[b] = a;
  }

  // ── Dissection ──
  const order = new Int32Array(m);
  let slot = m;
  const place = (link: number) => {
    for (let i = linkStart[link]; i < linkStart[link + 1]; i++) order[--slot] = byLink[i];
  };

  const perm = Int32Array.from({ length: n }, (_, v) => v);
  const side = new Uint8Array(n);
  const best = new Uint8Array(n);
  const queue = new Int32Array(n);
  const projected = new Float64Array(n);
  const sorted = new Float64Array(n);
  /** Edges of each road, all of which a cut through it cuts. */
  const width = adjacentLink.map((l) => linkStart[l + 1] - linkStart[l]);
  /** Flow that still fits through a road, leaving the node it is listed under. */
  const room = new Int32Array(first[n]);
  const mark = new Int32Array(n);
  let round = 0;
  /** Source nodes with a road out of the source side. */
  const border = new Int32Array(n);
  let borders = 0;
  /** The source node whose tree a node was reached in, and the road it was reached by. */
  const root = new Int32Array(n);
  const via = new Int32Array(n);
  let reached = 0;

  /**
   * Grows a tree from every border node at once and sends one unit of flow along each
   * that gets to the sink. The trees share no node, so neither do the paths. Returns the
   * flow added. When that is none, the `reached` nodes are all the source can get to.
   */
  const augment = (): number => {
    let sent = 0;
    let tail = 0;
    round++;
    for (; tail < borders; tail++) {
      const v = border[tail];
      queue[tail] = v;
      mark[v] = round;
      root[v] = v;
      via[v] = -1;
    }
    for (let head = 0; head < tail; head++) {
      const u = queue[head];
      const start = root[u];
      if (mark[start] !== round) continue;
      for (let a = first[u]; a < last[u]; a++) {
        const v = adjacentNode[a];
        if (mark[v] >= round || room[a] === 0) continue;
        if (mark[v] === SINK) {
          for (let b = a; b !== -1; b = via[adjacentNode[twin[b]]]) {
            room[b]--;
            room[twin[b]]++;
          }
          mark[start] = SOURCE;
          sent++;
          break;
        }
        mark[v] = round;
        root[v] = start;
        via[v] = a;
        queue[tail++] = v;
      }
    }
    reached = tail - borders;
    return sent;
  };

  const stack: Array<[lo: number, hi: number, connected: boolean]> = [[0, n, false]];
  for (let top = stack.pop(); top; top = stack.pop()) {
    const [lo, hi, connected] = top;
    const size = hi - lo;
    if (size === 1) {
      // Only a road back to the node itself can be left.
      const v = perm[lo];
      for (let a = first[v]; a < last[v]; a++) place(adjacentLink[a]);
      continue;
    }

    if (!connected) {
      // Group the nodes by component and handle each on its own.
      for (let i = lo; i < hi; i++) mark[perm[i]] = 0;
      const parts: typeof stack = [];
      let tail = 0;
      for (let i = lo; i < hi; i++) {
        if (mark[perm[i]] !== 0) continue;
        const from = tail;
        queue[tail++] = perm[i];
        mark[perm[i]] = 1;
        for (let head = from; head < tail; head++) {
          const u = queue[head];
          for (let a = first[u]; a < last[u]; a++) {
            const v = adjacentNode[a];
            if (mark[v] !== 0) continue;
            mark[v] = 1;
            queue[tail++] = v;
          }
        }
        parts.push([lo + from, lo + tail, true]);
      }
      perm.set(queue.subarray(0, size), lo);
      stack.push(...parts);
      continue;
    }

    const held = Math.max(1, Math.floor(size * BALANCE));
    let bestCut = Infinity;
    let bestSmall = 0;
    for (let d = 0; d < (size > 2 ? DIRECTIONS.length : 1); d++) {
      const [dx, dy] = DIRECTIONS[d];
      for (let i = 0; i < size; i++) {
        const v = perm[lo + i];
        projected[i] = sorted[i] = x[v] * dx + y[v] * dy;
        for (let a = first[v]; a < last[v]; a++) room[a] = width[a];
      }
      const from = select(sorted, 0, size - 1, held - 1);
      const to = select(sorted, held - 1, size - 1, size - held);
      let sources = 0;
      let sinks = 0;
      // Strictly inside the bands first, then as many on the line as fit.
      for (let i = 0; i < size; i++) {
        const v = perm[lo + i];
        mark[v] = projected[i] < from ? SOURCE : projected[i] > to ? SINK : FREE;
        if (mark[v] === SOURCE) sources++;
        else if (mark[v] === SINK) sinks++;
      }
      for (let i = 0; i < size && (sources < held || sinks < held); i++) {
        const v = perm[lo + i];
        if (mark[v] !== FREE) continue;
        if (projected[i] === from && sources < held) {
          mark[v] = SOURCE;
          sources++;
        } else if (projected[i] === to && sinks < held) {
          mark[v] = SINK;
          sinks++;
        }
      }
      borders = 0;
      for (let i = lo; i < hi; i++) {
        const v = perm[i];
        if (mark[v] !== SOURCE) continue;
        for (let a = first[v]; a < last[v]; a++) {
          if (mark[adjacentNode[a]] === SOURCE) continue;
          border[borders++] = v;
          break;
        }
      }

      let cut = 0;
      round = SINK;
      for (let sent = -1; sent !== 0 && cut <= bestCut; cut += sent) sent = augment();
      if (cut > bestCut) continue;
      // Everything the source still reaches is one side of a smallest cut.
      const small = Math.min(sources + reached, size - sources - reached);
      if (cut === bestCut && small <= bestSmall) continue;
      bestCut = cut;
      bestSmall = small;
      for (let i = lo; i < hi; i++) best[perm[i]] = mark[perm[i]] >= round ? 1 : 0;
    }

    let front = lo;
    for (let i = lo; i < hi; i++) side[perm[i]] = best[perm[i]];
    for (let i = lo; i < hi; i++) {
      const v = perm[i];
      let kept = first[v];
      for (let a = first[v]; a < last[v]; a++) {
        if (side[adjacentNode[a]] !== side[v]) {
          if (side[v] === 1) place(adjacentLink[a]);
          continue;
        }
        adjacentNode[kept] = adjacentNode[a];
        adjacentLink[kept] = adjacentLink[a];
        width[kept] = width[a];
        twin[kept] = twin[a];
        twin[twin[a]] = kept++;
      }
      last[v] = kept;
      if (side[v] !== 1) continue;
      perm[i] = perm[front];
      perm[front++] = v;
    }
    stack.push([front, hi, false], [lo, front, false]);
  }
  if (slot !== 0) throw new Error(`${slot} edges were left out of the contraction order`);
  return order;
}

/** `items` by rising key (below `n`), those with the same key in the order they came. */
function sortedBy(keys: Int32Array, n: number, items: Int32Array): Int32Array {
  const start = new Int32Array(n + 1);
  for (const key of keys) start[key + 1]++;
  for (let k = 0; k < n; k++) start[k + 1] += start[k];
  const sorted = new Int32Array(items.length);
  for (const item of items) sorted[start[keys[item]]++] = item;
  return sorted;
}

/**
 * The value that would be at `k` if `values[lo..hi]` were sorted. Moves the values so
 * that none before `k` is larger and none after it is smaller.
 */
function select(values: Float64Array, lo: number, hi: number, k: number): number {
  while (lo < hi) {
    const pivot = values[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (values[i] < pivot) i++;
      while (values[j] > pivot) j--;
      if (i <= j) {
        const moved = values[i];
        values[i++] = values[j];
        values[j--] = moved;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return values[k];
}

/** Node positions on a flat plane touching the middle of the map. */
function plane(roads: RoadTables): { x: Float64Array; y: Float64Array } {
  const { nodeCount, position, maxNetworkSpeed } = roads;
  const radius = EARTH_RADIUS_KM / maxNetworkSpeed;
  const points = new Float64Array(nodeCount * 3);
  const middle = [0, 0, 0];
  for (let v = 0; v < nodeCount; v++) {
    points.set(spherePoint(position[v * 2], position[v * 2 + 1], radius), v * 3);
    for (let k = 0; k < 3; k++) middle[k] += points[v * 3 + k];
  }
  const length = Math.hypot(...middle) || 1;
  const [cx, cy, cz] = middle.map((c) => c / length);
  const flat = Math.hypot(cx, cy) || 1;
  const east = [-cy / flat, cx / flat, 0];
  const north = [-cz * east[1], cz * east[0], cx * east[1] - cy * east[0]];
  const x = new Float64Array(nodeCount);
  const y = new Float64Array(nodeCount);
  for (let v = 0; v < nodeCount; v++) {
    const at = v * 3;
    x[v] = points[at] * east[0] + points[at + 1] * east[1] + points[at + 2] * east[2];
    y[v] = points[at] * north[0] + points[at + 1] * north[1] + points[at + 2] * north[2];
  }
  return { x, y };
}
