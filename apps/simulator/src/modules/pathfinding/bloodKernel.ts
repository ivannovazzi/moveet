/**
 * Loads the Blood pathfinding kernel (`kernel/search.blood`, compiled to
 * WebAssembly) and runs searches in it.
 *
 * The graph is packed straight into the module's linear memory, so a search
 * passes addresses and copies nothing. One instance per worker: the kernel keeps
 * its state in the graph block and is not re-entrant.
 */

import fs from "fs";
import { EDGE_BYTES, type FlatBlock, FlatGraph, TURN_BYTES } from "./flatGraph";
import type { SearchFunction } from "./flatSearch";
import type { RoadTables } from "./roadTables";

interface KernelExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc(bytes: number, align: number): number;
  /** Slices are (address, length) pairs, in the order `search.blood` takes them. */
  search(...args: number[]): void;
}

export interface BloodKernel {
  graph: FlatGraph;
  search: SearchFunction;
}

/**
 * Instantiates the kernel at `wasmPath` around a packed copy of the graph.
 * Throws when the file is missing or invalid or its memory cannot hold the graph.
 */
export function loadBloodKernel(
  wasmPath: string,
  roads: RoadTables,
  speedProfileRatio: number | null
): BloodKernel {
  const module = new WebAssembly.Module(fs.readFileSync(wasmPath));
  const kernel = new WebAssembly.Instance(module, {}).exports as unknown as KernelExports;
  kernel.__wasm_call_ctors?.();

  const allocate = (bytes: number): number => {
    const address = kernel.blood_alloc(bytes, 16) >>> 0;
    if (address === 0) throw new Error(`kernel could not allocate ${bytes} bytes`);
    return address;
  };
  // Allocating can grow the memory, which detaches earlier views. So the graph
  // block comes last, and nothing is allocated once it exists.
  const outcome = allocate(8);
  const graph = new FlatGraph(roads, speedProfileRatio, (bytes): FlatBlock => {
    const byteOffset = allocate(bytes);
    return { buffer: kernel.memory.buffer, byteOffset };
  });
  const out = new Int32Array(kernel.memory.buffer, outcome, 2);

  const { offsets, block } = graph;
  const { firstEdge } = roads;
  const edges = block.byteOffset + offsets.edges;
  const edgeRecords = (graph.edgeF.length * 8) / EDGE_BYTES;
  const turns = block.byteOffset + offsets.turns;
  const turnRecords = (graph.turnF.length * 8) / TURN_BYTES;
  const nodeSlots = block.byteOffset + offsets.nodes;
  const row = block.byteOffset + offsets.target;
  const keys = block.byteOffset + offsets.heapKeys;
  const ids = block.byteOffset + offsets.heapIds;

  return {
    graph,
    search: (_, start, target, arrival, highwayMask) => {
      kernel.search(
        ...[edges, edgeRecords, turns, turnRecords, nodeSlots, graph.nodeF.length],
        ...[row, graph.nodeStride, keys, graph.heapCapacity, ids, graph.heapCapacity, outcome, 2],
        ...[graph.landmarksActive ? graph.rows : 0, graph.search],
        ...[firstEdge[start], firstEdge[start + 1], arrival, target, highwayMask]
      );
      return { last: out[0], expanded: out[1] };
    },
  };
}
