/**
 * Splits a road graph into its main part and the fragments cut off from it.
 *
 * On a one-way street map some roads can be entered and never left, or left and
 * never entered: city exports are clipped at the edge of the area, which cuts
 * the return half of many one-way pairs. A vehicle in such a place has no route
 * to anywhere else. The main part is the largest strongly connected component:
 * every node in it can be reached from every other one, respecting one-ways.
 */

import type { Node } from "../../types";
import { SLICE_MASK } from "../../utils/sliced";

/**
 * The nodes outside the largest strongly connected component, usually far fewer
 * than those in it. Empty when the graph has no loop at all, where there is no
 * main part to prefer. Of two components of the same size, the one completed
 * first wins, which depends only on the order of `nodes`.
 *
 * Tarjan's algorithm with an explicit stack: one pass over nodes and edges, on
 * a few integers per node that are released on return. Yields every few
 * thousand steps (see `utils/sliced`).
 */
export function* findFragmentNodes(nodes: ReadonlyMap<string, Node>): Generator<void, Set<Node>> {
  const count = nodes.size;
  const list: Node[] = [];
  const indexOf = new Map<Node, number>();
  for (const node of nodes.values()) {
    indexOf.set(node, list.length);
    list.push(node);
    if ((list.length & SLICE_MASK) === 0) yield;
  }

  /** Visit order from 1; 0 is unvisited. */
  const order = new Int32Array(count);
  const low = new Int32Array(count);
  const nextEdge = new Int32Array(count);
  const parent = new Int32Array(count);
  /** Component from 1; 0 is not assigned yet. */
  const component = new Int32Array(count);
  const stack = new Int32Array(count);
  let stackSize = 0;
  let visited = 0;
  let components = 0;
  let largest = 0;
  let largestSize = 0;
  let steps = 0;

  for (let root = 0; root < count; root++) {
    if (order[root] !== 0) continue;
    parent[root] = -1;
    order[root] = low[root] = ++visited;
    stack[stackSize++] = root;
    let v = root;
    while (v !== -1) {
      if ((++steps & SLICE_MASK) === 0) yield;
      const { connections } = list[v];
      if (nextEdge[v] < connections.length) {
        const w = indexOf.get(connections[nextEdge[v]++].end);
        if (w === undefined) continue;
        if (order[w] === 0) {
          parent[w] = v;
          order[w] = low[w] = ++visited;
          stack[stackSize++] = w;
          v = w;
        } else if (component[w] === 0 && order[w] < low[v]) {
          low[v] = order[w];
        }
        continue;
      }
      if (low[v] === order[v]) {
        components++;
        let size = 0;
        let member: number;
        do {
          member = stack[--stackSize];
          component[member] = components;
          size++;
        } while (member !== v);
        if (size > largestSize) {
          largestSize = size;
          largest = components;
        }
      }
      const p = parent[v];
      if (p !== -1 && low[v] < low[p]) low[p] = low[v];
      v = p;
    }
  }

  const fragments = new Set<Node>();
  if (largestSize < 2) return fragments;
  for (let i = 0; i < count; i++) if (component[i] !== largest) fragments.add(list[i]);
  return fragments;
}
