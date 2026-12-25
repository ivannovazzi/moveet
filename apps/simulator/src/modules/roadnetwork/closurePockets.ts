/**
 * Finds the pockets a road closure leaves behind.
 *
 * Closing one segment of a one-way road cuts off more than that segment: on the
 * stretch before it, back to the last junction, there is no way on and no way
 * back. A vehicle that turns into it stands there until the road opens again.
 */

import type { Edge, Node } from "../../types";

/** What the closed roads cut off. Empty sets when they cut off nothing. */
export interface ClosurePockets {
  /** Nodes a vehicle cannot get away from while the roads are closed. */
  readonly noWayOut: ReadonlySet<Node>;
  /** Nodes that cannot be reached from elsewhere while the roads are closed. */
  readonly noWayIn: ReadonlySet<Node>;
}

export const NO_POCKETS: ClosurePockets = { noWayOut: new Set(), noWayIn: new Set() };

/** A cut-off area with more nodes than this is a district to drive around in, not a pocket. */
const MAX_POCKET_NODES = 1000;
/** On a small map, neither is one that takes up more than this share of it. */
const MAX_POCKET_SHARE = 0.25;

export interface PocketGraph {
  nodeCount: number;
  /** Roads that end at `node`. */
  roadsInto(node: Node): Edge[];
}

/**
 * The pockets cut off by `closed`. Only the surroundings of each closed road are
 * looked at, a few hundred nodes at most, not the whole map.
 */
export function findClosurePockets(
  closed: ReadonlyMap<string, Edge>,
  graph: PocketGraph
): ClosurePockets {
  const maxNodes = Math.min(MAX_POCKET_NODES, graph.nodeCount * MAX_POCKET_SHARE);
  const onward = (node: Node) =>
    node.connections.filter((edge) => !closed.has(edge.id)).map((edge) => edge.end);
  const back = (node: Node) =>
    graph
      .roadsInto(node)
      .filter((edge) => !closed.has(edge.id))
      .map((edge) => edge.start);
  const roads = [...closed.values()];
  return {
    noWayOut: cutOff(
      roads.map((edge) => edge.start),
      onward,
      back,
      maxNodes
    ),
    noWayIn: cutOff(
      roads.map((edge) => edge.end),
      back,
      onward,
      maxNodes
    ),
  };
}

/**
 * The nodes around `seeds` from which `onward` leads to no more than `maxNodes`
 * nodes. Whatever leads (`back`) into such a node is looked at as well.
 */
function cutOff(
  seeds: Node[],
  onward: (node: Node) => Node[],
  back: (node: Node) => Node[],
  maxNodes: number
): Set<Node> {
  const pocket = new Set<Node>();
  const free = new Set<Node>();

  /** Every node reached from `from`, or null when it gets away. */
  const explore = (from: Node): Set<Node> | null => {
    const reached = new Set([from]);
    for (const node of reached) {
      for (const next of onward(node)) {
        if (free.has(next)) return null;
        if (!pocket.has(next)) reached.add(next);
      }
      if (reached.size > maxNodes) return null;
    }
    return reached;
  };

  const queue = [...seeds];
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (pocket.has(node) || free.has(node)) continue;
    const reached = explore(node);
    if (!reached) {
      free.add(node);
      continue;
    }
    for (const inside of reached) {
      pocket.add(inside);
      queue.push(...back(inside));
    }
  }
  return pocket;
}
