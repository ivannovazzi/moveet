/**
 * The road graph packed into one flat buffer for the worker A* kernels.
 *
 * The object graph the worker parses out of the GeoJSON is convenient but slow
 * to search: every relaxation chases an edge object, its end node object and an
 * outgoing-edge array, looks bans and incidents up by string id, and derives a
 * turn cost and a great-circle distance with trigonometry. Here all of that is
 * worked out once, at build time, and laid out so that one relaxation reads one
 * transition record, one edge record and (the first time a node is seen in a
 * search) one node record.
 *
 * Everything the search reads or writes lives in a single block, so the same
 * bytes serve both kernels: the TypeScript one ({@link "./flatSearch"}) through
 * typed-array views and the Blood/WebAssembly one ({@link "./bloodKernel"})
 * directly, when the block was allocated inside the module's linear memory. A
 * kernel swap therefore needs no copy and no rebuild.
 *
 * ## Layout (little endian, 16-byte aligned sections)
 *
 *  - EDGE records, 32 bytes each, plus one sentinel. The index is the dense
 *    search index (node insertion order, then each node's edges), the same one
 *    `PathfindingEngine` and the learned-speed tables use:
 *      +0  f64 cost     hours to drive it now, Infinity when it cannot be used
 *      +8  f64 g        best known arrival cost, valid for the marking search
 *      +16 i32 mark     2 x search = reached, 2 x search + 1 = expanded
 *      +20 i32 prev     edge before it on the best path, -1 for a first edge
 *      +24 u32 end      end node index, highway class in the top 5 bits
 *      +28 i32 turns    first transition record; the next edge's ends the run
 *  - TURN records, 16 bytes each: every legal move from one edge onto the next.
 *    Banned turns, disallowed U-turns and moves onto impassable edges have no
 *    record, so the search never has to ask:
 *      +0  f64 cost     turn penalty, hours
 *      +8  i32 to       edge index
 *      +12 i32 -        padding
 *  - NODE records, `nodeStride` f64 each:
 *      0 h (cached), 1 search that cached it, 2-4 position (geo.ts, in hours),
 *      5 padding, then `rows` landmark-to-node and `rows` node-to-landmark costs
 *  - TARGET: one node-sized row holding the per-search side of the heuristic
 *  - HEAP keys (f64) and ids (i32)
 */

import { applyDynamicCost, clampLearnedSpeed } from "./cost";
import { EARTH_RADIUS_KM, spherePoint } from "./geo";
import { VALID_HIGHWAYS } from "../roadnetwork/types";
import type { LandmarkIndex } from "./landmarks";
import { isUTurnAllowed, turnCostHours, type DriveSide, type TurnNodeContext } from "./turns";

export const EDGE_BYTES = 32;
export const TURN_BYTES = 16;
/** f64 slots of a node record before its landmark columns. */
export const NODE_HEAD = 6;
/** Bits of an edge's `end` word that hold the node index; the rest is the highway class. */
export const NODE_BITS = 27;
export const NODE_MASK = (1 << NODE_BITS) - 1;

/**
 * Highest search number. Marks store `2 * search + 1` in an i32, so the marks
 * are cleared and numbering restarts when this is reached.
 */
export const MAX_SEARCH = 0x3ffffffe;

/** Highway classes in bit order for {@link FlatGraph.highwayMask}. */
const HIGHWAY_CLASSES: readonly string[] = [...VALID_HIGHWAYS];

/** The edge shape the packer reads (the worker's `WorkerEdge`). */
export interface FlatSourceEdge {
  id: string;
  endNode: FlatSourceNode;
  distance: number;
  bearing: number;
  oneway: boolean;
  freeFlowSpeed: number;
  highway: string;
  smoothnessFactor: number;
  baseTravelTime: number;
  nodeDelayH: number;
}

/** The node shape the packer reads (the worker's `WorkerNode`). */
export interface FlatSourceNode {
  id: string;
  lat: number;
  lon: number;
  edges: FlatSourceEdge[];
  trafficSignal?: boolean;
  degree: number;
  index: number;
  altIndex: number;
}

export interface FlatGraphOptions {
  turnBans: ReadonlyMap<string, ReadonlySet<string>>;
  driveSide: DriveSide;
  maxNetworkSpeed: number;
  landmarks: LandmarkIndex | null;
  speedProfileRatio: number | null;
}

/** A 16-byte aligned block of memory to put the graph in. */
export interface FlatBlock {
  buffer: ArrayBuffer;
  byteOffset: number;
}

/** Byte offsets of each section from the start of the block. */
export interface FlatOffsets {
  edges: number;
  turns: number;
  nodes: number;
  target: number;
  heapKeys: number;
  heapIds: number;
  total: number;
}

const align16 = (n: number): number => (n + 15) & ~15;

export class FlatGraph {
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly turnCount: number;
  /** Landmark columns per direction: the landmark count rounded up to even. */
  readonly rows: number;
  /** f64 slots per node record. */
  readonly nodeStride: number;
  /** Most entries a single search can push (see the constructor). */
  readonly heapCapacity: number;
  readonly offsets: FlatOffsets;
  readonly block: FlatBlock;

  // Views over the block. The f64 and i32 pairs alias the same records.
  readonly edgeF: Float64Array;
  readonly edgeI: Int32Array;
  readonly turnF: Float64Array;
  readonly turnI: Int32Array;
  readonly nodeF: Float64Array;
  readonly target: Float64Array;
  readonly heapKeys: Float64Array;
  readonly heapIds: Int32Array;

  /** Edges leaving node `n` are `[firstEdge[n], firstEdge[n + 1])`. */
  readonly firstEdge: Int32Array;
  readonly edgeFrom: Int32Array;
  readonly edgeDistance: Float64Array;

  /** Search number of the running or last search; see {@link beginSearch}. */
  search = 0;
  /** Rises when weather or learned speeds change edge costs. Incidents do not count. */
  costVersion = 0;
  /** Whether any landmark bounds the current target. */
  landmarksActive = false;

  /** Landmarks in use; the tables themselves are copied into the node records. */
  private readonly landmarkCount: number;
  private readonly speedProfileRatio: number | null;
  private readonly freeFlow: Float64Array;
  private readonly nodeDelay: Float64Array;
  private readonly passable: Uint8Array;
  private readonly staticBase: Float64Array;
  /** `staticBase`, or the learned-speed cost while an edge is in the active table. */
  private readonly base: Float64Array;
  private overridden = new Int32Array(0);
  private weatherFactor = 1;
  /** Edges whose cost currently carries an incident, restored by the next call. */
  private incidentEdges: number[] = [];

  /**
   * @param nodes     The object graph in search order (`index` already assigned).
   * @param allocate  Provides the block; defaults to an ordinary ArrayBuffer.
   */
  constructor(
    nodes: readonly FlatSourceNode[],
    options: FlatGraphOptions,
    allocate: (bytes: number) => FlatBlock = (bytes) => ({
      buffer: new ArrayBuffer(bytes),
      byteOffset: 0,
    })
  ) {
    const nodeCount = nodes.length;
    if (nodeCount > NODE_MASK) throw new Error(`Road network too large: ${nodeCount} nodes`);
    this.nodeCount = nodeCount;
    this.landmarkCount = options.landmarks?.count ?? 0;
    this.speedProfileRatio = options.speedProfileRatio;

    // ── Edges, per-edge cost inputs ──
    this.firstEdge = new Int32Array(nodeCount + 1);
    let edgeCount = 0;
    let maxOut = 0;
    for (let n = 0; n < nodeCount; n++) {
      this.firstEdge[n] = edgeCount;
      edgeCount += nodes[n].edges.length;
      maxOut = Math.max(maxOut, nodes[n].edges.length);
    }
    this.firstEdge[nodeCount] = edgeCount;
    this.edgeCount = edgeCount;
    this.edgeFrom = new Int32Array(edgeCount);
    this.edgeDistance = new Float64Array(edgeCount);
    this.freeFlow = new Float64Array(edgeCount);
    this.nodeDelay = new Float64Array(edgeCount);
    this.passable = new Uint8Array(edgeCount);
    this.staticBase = new Float64Array(edgeCount);
    for (const node of nodes) {
      let e = this.firstEdge[node.index];
      for (const edge of node.edges) {
        this.edgeFrom[e] = node.index;
        this.edgeDistance[e] = edge.distance;
        this.freeFlow[e] = edge.freeFlowSpeed;
        this.nodeDelay[e] = edge.nodeDelayH;
        this.passable[e] = edge.smoothnessFactor === 0 ? 0 : 1;
        this.staticBase[e] = edge.baseTravelTime;
        e++;
      }
    }
    this.base = this.staticBase.slice();

    // ── Transitions ──
    const turnOffsets = new Int32Array(edgeCount + 1);
    const turnTo: number[] = [];
    const turnCost: number[] = [];
    for (const node of nodes) {
      for (let k = 0; k < node.edges.length; k++) {
        const e = this.firstEdge[node.index] + k;
        turnOffsets[e] = turnTo.length;
        this.appendTurns(node, node.edges[k], options, turnTo, turnCost);
      }
    }
    const turnCount = turnTo.length;
    turnOffsets[edgeCount] = turnCount;
    this.turnCount = turnCount;

    // ── Block ──
    this.rows = this.landmarkCount + (this.landmarkCount & 1);
    this.nodeStride = NODE_HEAD + 2 * this.rows;
    // An edge is expanded at most once per search and pushes at most one entry
    // per transition, on top of the seeds, so the heap can never outgrow this.
    this.heapCapacity = turnCount + maxOut + 1;
    const offsets = { edges: 0 } as FlatOffsets;
    offsets.turns = align16((edgeCount + 1) * EDGE_BYTES);
    offsets.nodes = offsets.turns + align16(turnCount * TURN_BYTES);
    offsets.target = offsets.nodes + align16(nodeCount * this.nodeStride * 8);
    offsets.heapKeys = offsets.target + align16(this.nodeStride * 8);
    offsets.heapIds = offsets.heapKeys + align16(this.heapCapacity * 8);
    offsets.total = offsets.heapIds + align16(this.heapCapacity * 4);
    this.offsets = offsets;
    this.block = allocate(offsets.total);

    const { buffer, byteOffset } = this.block;
    const f64 = (at: number, length: number) => new Float64Array(buffer, byteOffset + at, length);
    const i32 = (at: number, length: number) => new Int32Array(buffer, byteOffset + at, length);
    this.edgeF = f64(offsets.edges, (edgeCount + 1) * 4);
    this.edgeI = i32(offsets.edges, (edgeCount + 1) * 8);
    this.turnF = f64(offsets.turns, turnCount * 2);
    this.turnI = i32(offsets.turns, turnCount * 4);
    this.nodeF = f64(offsets.nodes, nodeCount * this.nodeStride);
    this.target = f64(offsets.target, this.nodeStride);
    this.heapKeys = f64(offsets.heapKeys, this.heapCapacity);
    this.heapIds = i32(offsets.heapIds, this.heapCapacity);

    // A block carved out of WebAssembly memory is not zeroed for us.
    this.edgeF.fill(0);
    this.nodeF.fill(0);
    for (const node of nodes) {
      let e = this.firstEdge[node.index];
      for (const edge of node.edges) {
        const cls = Math.max(0, HIGHWAY_CLASSES.indexOf(edge.highway));
        this.edgeI[e * 8 + 6] = edge.endNode.index | (cls << NODE_BITS);
        e++;
      }
    }
    for (let e = 0; e <= edgeCount; e++) this.edgeI[e * 8 + 7] = turnOffsets[e];
    for (let t = 0; t < turnCount; t++) {
      this.turnF[t * 2] = turnCost[t];
      this.turnI[t * 4 + 2] = turnTo[t];
    }
    this.fillNodes(nodes, EARTH_RADIUS_KM / options.maxNetworkSpeed, options.landmarks);
    this.recomputeCosts();
  }

  /** Appends every legal move from `edge` (leaving `from`) onto the next edge. */
  private appendTurns(
    from: FlatSourceNode,
    edge: FlatSourceEdge,
    { turnBans, driveSide }: FlatGraphOptions,
    turnTo: number[],
    turnCost: number[]
  ): void {
    const via = edge.endNode;
    const context: TurnNodeContext = {
      degree: via.degree,
      signalized: via.trafficSignal === true,
    };
    const bans = turnBans.get(edge.id);
    const uTurnAllowed = isUTurnAllowed(via.degree, via.edges.length);
    for (let k = 0; k < via.edges.length; k++) {
      const next = via.edges[k];
      if (next.smoothnessFactor === 0 || bans?.has(next.id)) continue;
      const isUTurn = next.endNode === from;
      if (isUTurn && !uTurnAllowed) continue;
      turnTo.push(this.firstEdge[via.index] + k);
      turnCost.push(
        turnCostHours(edge.bearing, next.bearing, isUTurn, !edge.oneway, context, driveSide)
      );
    }
  }

  private fillNodes(
    nodes: readonly FlatSourceNode[],
    radius: number,
    landmarks: LandmarkIndex | null
  ): void {
    const { nodeF, nodeStride, rows } = this;
    for (const node of nodes) {
      const at = node.index * nodeStride;
      const [x, y, z] = spherePoint(node.lat, node.lon, radius);
      nodeF[at + 2] = x;
      nodeF[at + 3] = y;
      nodeF[at + 4] = z;
      if (!landmarks) continue;
      for (let l = 0; l < landmarks.count; l++) {
        const slot = l * landmarks.nodeCount + node.altIndex;
        nodeF[at + NODE_HEAD + l] = landmarks.distFrom[slot];
        nodeF[at + NODE_HEAD + rows + l] = landmarks.distTo[slot];
      }
    }
  }

  // ─── Costs ─────────────────────────────────────────────────────────

  private costOf(edge: number, incidentFactor: number | undefined): number {
    if (this.passable[edge] === 0 || incidentFactor === 0) return Infinity;
    return applyDynamicCost(
      this.base[edge],
      incidentFactor,
      this.nodeDelay[edge],
      this.weatherFactor
    );
  }

  private recomputeCosts(): void {
    this.costVersion++;
    this.incidentEdges.length = 0;
    for (let e = 0; e < this.edgeCount; e++) this.edgeF[e * 4] = this.costOf(e, undefined);
  }

  /** Sets the global weather factor (already clamped) on every edge cost. */
  setWeatherFactor(factor: number): void {
    if (factor === this.weatherFactor) return;
    this.weatherFactor = factor;
    this.recomputeCosts();
  }

  /**
   * Replaces the learned-speed table: listed edges are priced at their clamped
   * learned speed, edges of the previous table go back to their static cost.
   * A no-op when speed profiles are disabled for this graph.
   */
  setSpeedOverrides(table: { indices: ArrayLike<number>; speeds: ArrayLike<number> }): void {
    const ratio = this.speedProfileRatio;
    if (ratio === null) return;
    this.costVersion++;
    for (const e of this.overridden) {
      this.base[e] = this.staticBase[e];
      this.edgeF[e * 4] = this.costOf(e, undefined);
    }
    const applied: number[] = [];
    for (let k = 0; k < table.indices.length; k++) {
      const e = table.indices[k];
      if (!(e >= 0 && e < this.edgeCount) || !(table.speeds[k] > 0)) continue;
      this.base[e] =
        this.edgeDistance[e] / clampLearnedSpeed(table.speeds[k], this.freeFlow[e], ratio);
      this.edgeF[e * 4] = this.costOf(e, undefined);
      applied.push(e);
    }
    this.overridden = Int32Array.from(applied);
  }

  /** Prices `edge` with an incident factor until {@link clearIncidents}. */
  setIncident(edge: number, factor: number): void {
    this.edgeF[edge * 4] = this.costOf(edge, factor);
    this.incidentEdges.push(edge);
  }

  /** Restores every edge priced by {@link setIncident}. */
  clearIncidents(): void {
    for (const e of this.incidentEdges) this.edgeF[e * 4] = this.costOf(e, undefined);
    this.incidentEdges.length = 0;
  }

  // ─── Search setup ──────────────────────────────────────────────────

  /** Bit mask of the restricted classes; unknown names restrict nothing. */
  highwayMask(restricted: readonly string[] | undefined): number {
    let mask = 0;
    for (const name of restricted ?? []) {
      const cls = HIGHWAY_CLASSES.indexOf(name);
      if (cls >= 0) mask |= 1 << cls;
    }
    return mask;
  }

  /** Starts a search towards `target`: numbers it and pins the heuristic. */
  beginSearch(target: number): void {
    if (this.search >= MAX_SEARCH) {
      for (let e = 0; e < this.edgeCount; e++) this.edgeI[e * 8 + 4] = 0;
      for (let n = 0; n < this.nodeCount; n++) this.nodeF[n * this.nodeStride + 1] = 0;
      this.search = 0;
    }
    this.search++;

    const { nodeF, nodeStride, rows, target: row } = this;
    const at = target * nodeStride;
    row[2] = nodeF[at + 2];
    row[3] = nodeF[at + 3];
    row[4] = nodeF[at + 4];
    this.landmarksActive = false;
    for (let l = 0; l < rows; l++) {
      // A landmark that cannot reach the target (or be reached from it) says
      // nothing about it. An infinite row entry makes its term -Infinity (or
      // NaN), which loses every comparison, so it needs no test in the search.
      const from = l < this.landmarkCount ? nodeF[at + NODE_HEAD + l] : Infinity;
      const to = l < this.landmarkCount ? nodeF[at + NODE_HEAD + rows + l] : Infinity;
      row[NODE_HEAD + l] = from === Infinity ? -Infinity : from;
      row[NODE_HEAD + rows + l] = to;
      if (from !== Infinity || to !== Infinity) this.landmarksActive = true;
    }
  }
}
