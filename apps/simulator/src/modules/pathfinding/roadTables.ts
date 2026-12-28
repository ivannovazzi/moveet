/**
 * What the pathfinding workers need to know about the roads, in flat arrays.
 *
 * The main thread writes them down once from the graph it has built and every
 * worker reads the same copy: the arrays are in shared memory and nobody changes
 * them afterwards. So no worker has to read the map file, and a second worker
 * costs only the memory it searches with.
 *
 * Nodes and edges go by number everywhere in pathfinding: nodes in the order they
 * were added to the graph, and edges node by node in the order of its connections,
 * as in `PathfindingEngine.edgeIndexOf`.
 */

import type { Edge, Node } from "../../types";
import { SLICE_MASK } from "../../utils/sliced";
import { VALID_HIGHWAYS } from "../roadnetwork/types";
import { computeBaseTravelTime } from "./cost";
import type { AltIndexed, LandmarkIndex } from "./landmarks";
import { isUTurnAllowed, turnCostHours, type DriveSide, type TurnNodeContext } from "./turns";

/** Bits of {@link RoadTables.edgeEnd} that hold the node; the rest is the highway class. */
export const NODE_BITS = 27;
export const NODE_MASK = (1 << NODE_BITS) - 1;

/** Highway classes in the order of the bits of a mask of barred classes. */
export const HIGHWAY_CLASSES: readonly string[] = [...VALID_HIGHWAYS];

export interface RoadTables {
  nodeCount: number;
  edgeCount: number;
  turnCount: number;
  maxNetworkSpeed: number;

  /** `[lat, lon]` per node. */
  position: Float64Array;
  /** Edges leaving node `n` are `[firstEdge[n], firstEdge[n + 1])`. */
  firstEdge: Int32Array;

  edgeFrom: Int32Array;
  /** End node, with the highway class above {@link NODE_BITS}. */
  edgeEnd: Int32Array;
  edgeDistance: Float64Array;
  freeFlow: Float64Array;
  /** Hours lost to signals and signs at the end of the edge. */
  nodeDelay: Float64Array;
  passable: Uint8Array;
  /** Hours to drive the edge when nothing is going on. */
  baseCost: Float64Array;

  /**
   * Every legal move from edge `e` onto the next is a turn, `[firstTurn[e],
   * firstTurn[e + 1])`. Banned turns, disallowed U-turns and moves onto impassable
   * edges are not listed, so a search never has to ask.
   */
  firstTurn: Int32Array;
  turnTo: Int32Array;
  /** Hours the turn itself takes. */
  turnCost: Float64Array;

  /** Landmark distances and each node's place in them, for the A* kernels only. */
  landmarks: LandmarkIndex | null;
  landmarkSlot: Int32Array;
}

export interface RoadTablesOptions {
  turnBans: ReadonlyMap<string, ReadonlySet<string>>;
  driveSide: DriveSide;
  maxNetworkSpeed: number;
  landmarks: LandmarkIndex | null;
}

export const sharedInts = (length: number): Int32Array<SharedArrayBuffer> =>
  new Int32Array(new SharedArrayBuffer(length * 4));
export const sharedDoubles = (length: number): Float64Array<SharedArrayBuffer> =>
  new Float64Array(new SharedArrayBuffer(length * 8));

/** A copy of `values` that threads can share. */
export function shareInts(values: ArrayLike<number>): Int32Array<SharedArrayBuffer> {
  const copy = sharedInts(values.length);
  copy.set(values);
  return copy;
}

function shareDoubles(values: ArrayLike<number>): Float64Array<SharedArrayBuffer> {
  const copy = sharedDoubles(values.length);
  copy.set(values);
  return copy;
}

/** Writes down the graph with these nodes. A generator, see `utils/sliced`. */
export function* packRoads(
  nodes: ReadonlyMap<string, Node>,
  options: RoadTablesOptions
): Generator<void, RoadTables> {
  const { turnBans, driveSide, maxNetworkSpeed, landmarks } = options;
  const nodeCount = nodes.size;
  if (nodeCount > NODE_MASK) throw new Error(`Road network too large: ${nodeCount} nodes`);

  const position = sharedDoubles(nodeCount * 2);
  const firstEdge = sharedInts(nodeCount + 1);
  const landmarkSlot = sharedInts(landmarks ? nodeCount : 0);
  const indexOf = new Map<Node, number>();
  let n = 0;
  let edgeCount = 0;
  for (const node of nodes.values()) {
    indexOf.set(node, n);
    position[n * 2] = node.coordinates[0];
    position[n * 2 + 1] = node.coordinates[1];
    if (landmarks) landmarkSlot[n] = (node as Node & AltIndexed).altIndex ?? -1;
    edgeCount += node.connections.length;
    firstEdge[++n] = edgeCount;
    if ((n & SLICE_MASK) === 0) yield;
  }

  const edgeFrom = sharedInts(edgeCount);
  const edgeEnd = sharedInts(edgeCount);
  const edgeDistance = sharedDoubles(edgeCount);
  const freeFlow = sharedDoubles(edgeCount);
  const nodeDelay = sharedDoubles(edgeCount);
  const passable = new Uint8Array(new SharedArrayBuffer(edgeCount));
  const baseCost = sharedDoubles(edgeCount);
  let e = 0;
  let mostTurns = 0;
  n = 0;
  for (const node of nodes.values()) {
    for (const edge of node.connections) {
      edgeFrom[e] = n;
      const highway = Math.max(0, HIGHWAY_CLASSES.indexOf(edge.highway));
      edgeEnd[e] = (indexOf.get(edge.end) as number) | (highway << NODE_BITS);
      edgeDistance[e] = edge.distance;
      freeFlow[e] = edge.freeFlowSpeed ?? edge.maxSpeed;
      nodeDelay[e] = edge.nodeDelayH ?? 0;
      passable[e] = edge.smoothnessFactor === 0 ? 0 : 1;
      baseCost[e] = computeBaseTravelTime(edge, node.connections.length);
      mostTurns += edge.end.connections.length;
      e++;
    }
    if ((++n & SLICE_MASK) === 0) yield;
  }

  const firstTurn = sharedInts(edgeCount + 1);
  const turnTo = new Int32Array(mostTurns);
  const turnCost = new Float64Array(mostTurns);
  let turnCount = 0;
  e = 0;
  n = 0;
  for (const node of nodes.values()) {
    for (const edge of node.connections) {
      const via = edge.end;
      const onto = firstEdge[edgeEnd[e] & NODE_MASK];
      const context: TurnNodeContext = {
        degree: via.degree ?? via.connections.length,
        signalized: via.trafficSignal === true,
      };
      const bans = turnBans.get(edge.id);
      const uTurnAllowed = isUTurnAllowed(context.degree, via.connections.length);
      for (let k = 0; k < via.connections.length; k++) {
        const next: Edge = via.connections[k];
        if (next.smoothnessFactor === 0 || bans?.has(next.id)) continue;
        const isUTurn = next.end === node;
        if (isUTurn && !uTurnAllowed) continue;
        turnTo[turnCount] = onto + k;
        turnCost[turnCount++] = turnCostHours(
          edge.bearing,
          next.bearing,
          isUTurn,
          !edge.oneway,
          context,
          driveSide
        );
      }
      firstTurn[++e] = turnCount;
    }
    if ((++n & SLICE_MASK) === 0) yield;
  }

  return {
    nodeCount,
    edgeCount,
    turnCount,
    maxNetworkSpeed,
    position,
    firstEdge,
    edgeFrom,
    edgeEnd,
    edgeDistance,
    freeFlow,
    nodeDelay,
    passable,
    baseCost,
    firstTurn,
    turnTo: shareInts(turnTo.subarray(0, turnCount)),
    turnCost: shareDoubles(turnCost.subarray(0, turnCount)),
    landmarks: landmarks && {
      ...landmarks,
      landmarks: shareInts(landmarks.landmarks),
      distFrom: shareDoubles(landmarks.distFrom),
      distTo: shareDoubles(landmarks.distTo),
    },
    landmarkSlot,
  };
}
