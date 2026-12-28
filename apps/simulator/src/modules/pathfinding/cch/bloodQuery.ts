/**
 * Runs {@link "./query"}'s search in WebAssembly (`kernel/cch.blood`). The
 * hierarchy, its prices and the working memory live in the module's linear
 * memory, so a search copies nothing.
 */

import fs from "fs";
import type { CchPrices, CchTopology } from "./cch";
import type { CchScratch, CchSearch } from "./query";

interface CchExports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc(bytes: number, align: number): number;
  /** Slices are (address, length) pairs, in the order `cch.blood` takes them. */
  cch_query(...args: number[]): void;
}

export interface BloodCch {
  /** Price arrays to build each `CchMetric` on; only those can be searched. */
  prices: CchPrices[];
  scratch: CchScratch;
  /** The module's copy of `CchTopology.head`. */
  heads: Int32Array;
  search: CchSearch;
}

/**
 * Instantiates the module at `wasmPath` around a copy of the hierarchy, with room
 * for `metrics` price sets. Room that is never used is only address space: the
 * system hands out a page when it is first written. Throws when the file is
 * missing or invalid, or when the memory cannot hold the hierarchy.
 */
export function loadBloodCch(wasmPath: string, topology: CchTopology, metrics: number): BloodCch {
  const module = new WebAssembly.Module(fs.readFileSync(wasmPath));
  const kernel = new WebAssembly.Instance(module, {}).exports as unknown as CchExports;
  kernel.__wasm_call_ctors?.();

  const { stateCount: states, arcCount: arcs, maxEnds } = topology;
  // One block, doubles first: allocating again would detach the views into it.
  const doubles = metrics * 2 * arcs + 2 * states;
  const words = states + 1 + arcs + 2 * states + maxEnds + 2;
  let at = kernel.blood_alloc(doubles * 8 + words * 4, 16) >>> 0;
  if (at === 0) throw new Error("the kernel could not allocate the hierarchy");
  const f64 = (length: number) => {
    const view = new Float64Array(kernel.memory.buffer, at, length);
    at += view.byteLength;
    return view;
  };
  const i32 = (length: number) => {
    const view = new Int32Array(kernel.memory.buffer, at, length);
    at += view.byteLength;
    return view;
  };
  const prices = Array.from({ length: metrics }, () => ({ up: f64(arcs), down: f64(arcs) }));
  const from = f64(states).fill(Infinity);
  const to = f64(states).fill(Infinity);
  const first = i32(states + 1);
  first.set(topology.first);
  const head = i32(arcs);
  head.set(topology.head);
  const scratch = { from, to, fromArc: i32(states), toArc: i32(states), ends: i32(maxEnds) };
  const out = i32(2);

  const slice = (view: Float64Array | Int32Array) => [view.byteOffset, view.length];
  const { fromArc, toArc, ends } = scratch;
  const graph = [first, head].flatMap(slice);
  const working = [from, to, fromArc, toArc, ends, out].flatMap(slice);
  return {
    prices,
    scratch,
    heads: head,
    search: ({ up, down }, _, count) => {
      if (up.buffer !== kernel.memory.buffer) throw new Error("this metric is not in the kernel");
      kernel.cch_query(...graph, ...slice(up), ...slice(down), ...working, count);
      return { meet: out[0], visited: out[1] };
    },
  };
}
