/**
 * The contraction order for the customizable contraction hierarchy
 * ({@link "./cch"}): nested dissection by inertial flow.
 *
 * The hierarchy contracts states (arrived at the end of a road edge), so that
 * turn costs and turn bans are exact. Two states only touch when their edges
 * share a node. Cutting the road graph into two halves therefore separates the
 * states too: those of the cut roads go on top, and each half is cut again.
 */

import { type FlatGraph, NODE_MASK } from "../flatGraph";

/** Share of a cell's nodes tied to each side of a cut, so that no side starves. */
const BALANCE = 0.25;

/** Directions a cell is swept in when looking for its smallest cut. */
const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

/** Edge indices from the first contracted to the last. */
export function contractionOrder(graph: FlatGraph): Int32Array {
  const n = graph.nodeCount;
  const m = graph.edgeCount;
  const { x, y } = plane(graph);

  // ── Roads: one link per pair of joined nodes, holding the edges between them ──
  const keyed = new Float64Array(m);
  const low = new Int32Array(m);
  const high = new Int32Array(m);
  for (let e = 0; e < m; e++) {
    const from = graph.edgeFrom[e];
    const to = graph.edgeI[e * 8 + 6] & NODE_MASK;
    low[e] = Math.min(from, to);
    high[e] = Math.max(from, to);
    keyed[e] = low[e] * n + high[e];
  }
  const byLink = Int32Array.from({ length: m }, (_, e) => e).sort((a, b) => keyed[a] - keyed[b]);
  const linkStart = new Int32Array(m + 1);
  const linkA = new Int32Array(m);
  const linkB = new Int32Array(m);
  let links = 0;
  for (let i = 0; i < m; i++) {
    const e = byLink[i];
    if (i > 0 && keyed[byLink[i - 1]] === keyed[e]) continue;
    linkStart[links] = i;
    linkA[links] = low[e];
    linkB[links] = high[e];
    links++;
  }
  linkStart[links] = m;

  const first = new Int32Array(n + 1);
  for (let l = 0; l < links; l++) {
    first[linkA[l] + 1]++;
    if (linkB[l] !== linkA[l]) first[linkB[l] + 1]++;
  }
  for (let v = 0; v < n; v++) first[v + 1] += first[v];
  const adjacentNode = new Int32Array(first[n]);
  const adjacentLink = new Int32Array(first[n]);
  const cursor = first.slice(0, n);
  const join = (from: number, to: number, link: number) => {
    adjacentNode[cursor[from]] = to;
    adjacentLink[cursor[from]++] = link;
  };
  for (let l = 0; l < links; l++) {
    join(linkA[l], linkB[l], l);
    if (linkB[l] !== linkA[l]) join(linkB[l], linkA[l], l);
  }

  // ── Dissection ──
  const order = new Int32Array(m);
  let slot = m;
  const place = (link: number) => {
    for (let i = linkStart[link]; i < linkStart[link + 1]; i++) order[--slot] = byLink[i];
  };

  const perm = Int32Array.from({ length: n }, (_, v) => v);
  const cell = new Int32Array(n);
  let cells = 1;
  const flow = new Int8Array(links);
  const level = new Int32Array(n);
  const next = new Int32Array(n);
  /** 1 = tied to the source side, 2 = to the sink side. */
  const tied = new Uint8Array(n);
  const side = new Uint8Array(n);
  const best = new Uint8Array(n);
  const queue = new Int32Array(n);
  const path = new Int32Array(n + 1);
  const projected = new Float64Array(n);

  /** Room left for flow from `from` over adjacency slot `a`. */
  const room = (from: number, a: number): number => {
    const l = adjacentLink[a];
    const capacity = linkStart[l + 1] - linkStart[l];
    return from === linkA[l] ? capacity - flow[l] : capacity + flow[l];
  };
  const send = (from: number, a: number) => {
    const l = adjacentLink[a];
    flow[l] += from === linkA[l] ? 1 : -1;
  };

  /** Levels from the source side; the nodes reached, or -1 once the sink is. */
  const reach = (lo: number, hi: number, id: number): number => {
    let tail = 0;
    for (let i = lo; i < hi; i++) {
      const v = perm[i];
      level[v] = tied[v] === 1 ? 0 : -1;
      next[v] = first[v];
      if (tied[v] === 1) queue[tail++] = v;
    }
    let sink = false;
    for (let head = 0; head < tail; head++) {
      const u = queue[head];
      for (let a = first[u]; a < first[u + 1]; a++) {
        const v = adjacentNode[a];
        if (cell[v] !== id || level[v] >= 0 || room(u, a) <= 0) continue;
        level[v] = level[u] + 1;
        if (tied[v] === 2) sink = true;
        else queue[tail++] = v;
      }
    }
    return sink ? -1 : tail;
  };

  /** One blocking flow, given up on when the total passes `limit`. */
  const block = (lo: number, hi: number, id: number, total: number, limit: number): number => {
    for (let i = lo; i < hi; i++) {
      const start = perm[i];
      if (tied[start] !== 1) continue;
      let u = start;
      let depth = 0;
      for (;;) {
        if (tied[u] === 2) {
          let from = start;
          for (let d = 0; d < depth; d++) {
            send(from, path[d]);
            from = adjacentNode[path[d]];
          }
          if (++total >= limit) return total;
          u = start;
          depth = 0;
          continue;
        }
        let advanced = false;
        for (; next[u] < first[u + 1]; next[u]++) {
          const a = next[u];
          const v = adjacentNode[a];
          if (cell[v] !== id || level[v] !== level[u] + 1 || room(u, a) <= 0) continue;
          path[depth++] = a;
          u = v;
          advanced = true;
          break;
        }
        if (advanced) continue;
        if (depth === 0) break;
        depth--;
        u = depth === 0 ? start : adjacentNode[path[depth - 1]];
        next[u]++;
      }
    }
    return total;
  };

  const stack: Array<[lo: number, hi: number, connected: boolean]> = [[0, n, false]];
  for (let top = stack.pop(); top; top = stack.pop()) {
    const [lo, hi, connected] = top;
    const size = hi - lo;
    const id = cells++;
    for (let i = lo; i < hi; i++) cell[perm[i]] = id;
    if (size === 1) {
      const v = perm[lo];
      for (let a = first[v]; a < first[v + 1]; a++) {
        if (adjacentNode[a] === v) place(adjacentLink[a]);
      }
      continue;
    }

    if (!connected) {
      // Group the nodes by component and handle each on its own.
      let tail = 0;
      const bounds = [0];
      for (let i = lo; i < hi; i++) level[perm[i]] = -1;
      for (let i = lo; i < hi; i++) {
        if (level[perm[i]] >= 0) continue;
        let head = tail;
        queue[tail++] = perm[i];
        level[perm[i]] = 0;
        for (; head < tail; head++) {
          const u = queue[head];
          for (let a = first[u]; a < first[u + 1]; a++) {
            const v = adjacentNode[a];
            if (cell[v] !== id || level[v] >= 0) continue;
            level[v] = 0;
            queue[tail++] = v;
          }
        }
        bounds.push(tail);
      }
      perm.set(queue.subarray(0, size), lo);
      for (let c = 1; c < bounds.length; c++) {
        stack.push([lo + bounds[c - 1], lo + bounds[c], true]);
      }
      continue;
    }

    const held = Math.max(1, Math.floor(size * BALANCE));
    let bestCut = Infinity;
    let bestSmall = 0;
    for (const [dx, dy] of size > 2 ? DIRECTIONS : DIRECTIONS.slice(0, 1)) {
      for (let i = 0; i < size; i++) {
        const v = perm[lo + i];
        projected[i] = x[v] * dx + y[v] * dy;
        for (let a = first[v]; a < first[v + 1]; a++) flow[adjacentLink[a]] = 0;
      }
      const sorted = projected.slice(0, size).sort();
      const from = sorted[held - 1];
      const to = sorted[size - held];
      let sources = 0;
      let sinks = 0;
      // Strictly inside the bands first, then as many on the line as fit.
      for (let i = 0; i < size; i++) {
        const v = perm[lo + i];
        tied[v] = projected[i] < from ? 1 : projected[i] > to ? 2 : 0;
        if (tied[v] === 1) sources++;
        else if (tied[v] === 2) sinks++;
      }
      for (let i = 0; i < size; i++) {
        const v = perm[lo + i];
        if (tied[v] !== 0) continue;
        if (projected[i] === from && sources < held) {
          tied[v] = 1;
          sources++;
        } else if (projected[i] === to && sinks < held) {
          tied[v] = 2;
          sinks++;
        }
      }

      let cut = 0;
      let reached = -1;
      while (cut <= bestCut) {
        reached = reach(lo, hi, id);
        if (reached >= 0) break;
        cut = block(lo, hi, id, cut, bestCut === Infinity ? Infinity : bestCut + 1);
      }
      if (reached < 0 || cut > bestCut) continue;
      // Everything the source still reaches is one side of a smallest cut.
      const small = Math.min(reached, size - reached);
      if (cut === bestCut && small <= bestSmall) continue;
      bestCut = cut;
      bestSmall = small;
      for (let i = lo; i < hi; i++) best[perm[i]] = level[perm[i]] >= 0 ? 1 : 0;
    }

    let front = lo;
    for (let i = lo; i < hi; i++) side[perm[i]] = best[perm[i]];
    for (let i = lo; i < hi; i++) {
      const v = perm[i];
      if (side[v] !== 1) continue;
      for (let a = first[v]; a < first[v + 1]; a++) {
        const w = adjacentNode[a];
        if (cell[w] === id && side[w] === 0) place(adjacentLink[a]);
      }
      perm[i] = perm[front];
      perm[front++] = v;
    }
    stack.push([front, hi, false], [lo, front, false]);
  }
  if (slot !== 0) throw new Error(`${slot} edges were left out of the contraction order`);
  return order;
}

/** Node positions on a flat plane touching the middle of the map. */
function plane(graph: FlatGraph): { x: Float64Array; y: Float64Array } {
  const { nodeF, nodeStride, nodeCount } = graph;
  const middle = [0, 0, 0];
  for (let v = 0; v < nodeCount; v++) {
    for (let k = 0; k < 3; k++) middle[k] += nodeF[v * nodeStride + 2 + k];
  }
  const length = Math.hypot(...middle) || 1;
  const [cx, cy, cz] = middle.map((c) => c / length);
  const flat = Math.hypot(cx, cy) || 1;
  const east = [-cy / flat, cx / flat, 0];
  const north = [-cz * east[1], cz * east[0], cx * east[1] - cy * east[0]];
  const x = new Float64Array(nodeCount);
  const y = new Float64Array(nodeCount);
  for (let v = 0; v < nodeCount; v++) {
    const at = v * nodeStride + 2;
    x[v] = nodeF[at] * east[0] + nodeF[at + 1] * east[1] + nodeF[at + 2] * east[2];
    y[v] = nodeF[at] * north[0] + nodeF[at + 1] * north[1] + nodeF[at + 2] * north[2];
  }
  return { x, y };
}
