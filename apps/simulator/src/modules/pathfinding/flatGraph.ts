/**
 * The road graph packed into one flat buffer for the worker A* kernels.
 *
 * It holds the {@link RoadTables} again, laid out so that one relaxation reads one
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
 *  - TURN records, 16 bytes each: every legal move from one edge onto the next:
 *      +0  f64 cost     turn penalty, hours
 *      +8  i32 to       edge index
 *      +12 i32 -        padding
 *  - NODE records, `nodeStride` f64 each:
 *      0 h (cached), 1 search that cached it, 2-4 position (geo.ts, in hours),
 *      5 padding, then `rows` landmark-to-node and `rows` node-to-landmark costs
 *  - TARGET: one node-sized row holding the per-search side of the heuristic
 *  - HEAP keys (f64) and ids (i32)
 */

import { EARTH_RADIUS_KM, spherePoint } from "./geo";
import { RoadGraph } from "./roadGraph";
import type { RoadTables } from "./roadTables";

export const EDGE_BYTES = 32;
export const TURN_BYTES = 16;
/** f64 slots of a node record before its landmark columns. */
export const NODE_HEAD = 6;
/**
 * Highest search number. Marks store `2 * search + 1` in an i32, so the marks
 * are cleared and numbering restarts when this is reached.
 */
export const MAX_SEARCH = 0x3ffffffe;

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

export class FlatGraph extends RoadGraph {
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

  /** Search number of the running or last search; see {@link beginSearch}. */
  search = 0;
  /** Whether any landmark bounds the current target. */
  landmarksActive = false;

  /** Landmarks in use; the tables themselves are copied into the node records. */
  private readonly landmarkCount: number;

  /** @param allocate  Provides the block; defaults to an ordinary ArrayBuffer. */
  constructor(
    roads: RoadTables,
    speedProfileRatio: number | null,
    allocate: (bytes: number) => FlatBlock = (bytes) => ({
      buffer: new ArrayBuffer(bytes),
      byteOffset: 0,
    })
  ) {
    super(roads, speedProfileRatio);
    const { nodeCount, edgeCount, turnCount, firstEdge, edgeEnd, firstTurn } = roads;
    this.landmarkCount = roads.landmarks?.count ?? 0;
    let maxOut = 0;
    for (let n = 0; n < nodeCount; n++) maxOut = Math.max(maxOut, firstEdge[n + 1] - firstEdge[n]);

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
    for (let e = 0; e < edgeCount; e++) {
      this.edgeF[e * 4] = this.cost[e];
      this.edgeI[e * 8 + 6] = edgeEnd[e];
    }
    for (let e = 0; e <= edgeCount; e++) this.edgeI[e * 8 + 7] = firstTurn[e];
    for (let t = 0; t < turnCount; t++) {
      this.turnF[t * 2] = roads.turnCost[t];
      this.turnI[t * 4 + 2] = roads.turnTo[t];
    }
    this.fillNodes(roads);
  }

  private fillNodes({ position, landmarks, landmarkSlot, maxNetworkSpeed }: RoadTables): void {
    const { nodeF, nodeStride, rows } = this;
    const radius = EARTH_RADIUS_KM / maxNetworkSpeed;
    for (let n = 0; n < this.nodeCount; n++) {
      const at = n * nodeStride;
      nodeF.set(spherePoint(position[n * 2], position[n * 2 + 1], radius), at + 2);
      if (!landmarks) continue;
      for (let l = 0; l < landmarks.count; l++) {
        const slot = l * landmarks.nodeCount + landmarkSlot[n];
        nodeF[at + NODE_HEAD + l] = landmarks.distFrom[slot];
        nodeF[at + NODE_HEAD + rows + l] = landmarks.distTo[slot];
      }
    }
  }

  protected override setCost(edge: number, cost: number): void {
    super.setCost(edge, cost);
    this.edgeF[edge * 4] = cost;
  }

  // ─── Search setup ──────────────────────────────────────────────────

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
