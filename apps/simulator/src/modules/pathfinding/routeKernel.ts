/**
 * What a pathfinding worker answers route requests with: a packed graph
 * ({@link "./flatGraph"}), one of two interchangeable A* kernels over it, and the
 * translation between the string ids of the protocol and the packed indices.
 *
 * `PATHFINDING_KERNEL` picks the kernel. Both return the same routes, so when the
 * WebAssembly one cannot be loaded, or traps during a search, the TypeScript one
 * takes over for the rest of the worker's life. After a trap it carries on over
 * the same memory, and answers the very request that failed.
 */

import { loadBloodKernel } from "./bloodKernel";
import { FlatGraph, type FlatGraphOptions, type FlatSourceNode, NODE_MASK } from "./flatGraph";
import { flatSearch, type SearchFunction } from "./flatSearch";

/** Values of `PATHFINDING_KERNEL`. */
export const PATHFINDING_KERNELS = ["blood", "typescript"] as const;
export type PathfindingKernel = (typeof PATHFINDING_KERNELS)[number];

/** Used when a worker or pool is created without an explicit choice. */
export const DEFAULT_PATHFINDING_KERNEL: PathfindingKernel = "blood";

export interface RouteKernelOptions extends FlatGraphOptions {
  kernel: PathfindingKernel;
  /** The compiled Blood kernel; only read when `kernel` is `blood`. */
  wasmPath: string;
  /** Told why, at most once, when Blood was asked for and TypeScript is used. */
  onFallback?: (reason: string) => void;
}

/** The edge a moving vehicle arrives at the start node on. */
export interface RouteArrival {
  edgeId: string;
  /** The arrival edge's start node id. */
  startId: string;
}

export interface KernelRoute {
  edgeIds: string[];
  distance: number;
}

export class RouteKernel {
  readonly graph: FlatGraph;
  private search: SearchFunction;
  private active: PathfindingKernel;
  private readonly onFallback: ((reason: string) => void) | undefined;
  private readonly nodeIds: string[] = [];
  private readonly nodeIndex = new Map<string, number>();
  private lastExpanded = 0;

  /** @param nodes  The object graph in search order (`index` already assigned). */
  constructor(nodes: readonly FlatSourceNode[], options: RouteKernelOptions) {
    for (const node of nodes) {
      this.nodeIds[node.index] = node.id;
      this.nodeIndex.set(node.id, node.index);
    }
    this.onFallback = options.onFallback;
    if (options.kernel === "blood") {
      try {
        const blood = loadBloodKernel(options.wasmPath, nodes, options);
        this.graph = blood.graph;
        this.search = blood.search;
        this.active = "blood";
        return;
      } catch (err) {
        this.onFallback?.(`could not load it: ${(err as Error).message}`);
      }
    }
    this.graph = new FlatGraph(nodes, options);
    this.search = flatSearch;
    this.active = "typescript";
  }

  /** The kernel in use, which is not the one asked for after a fallback. */
  get kernel(): PathfindingKernel {
    return this.active;
  }

  /** Edges expanded by the last search. */
  get expanded(): number {
    return this.lastExpanded;
  }

  /**
   * The cheapest route from `startId` to `endId`, or null when there is none or
   * an id is unknown. An `arrival` edge that does not exist or does not end at
   * the start leaves the search unconstrained, as in `PathfindingEngine`.
   */
  findRoute(
    startId: string,
    endId: string,
    incidentEdges?: Record<string, number>,
    restrictedHighways?: string[],
    arrival?: RouteArrival
  ): KernelRoute | null {
    const start = this.nodeIndex.get(startId);
    const end = this.nodeIndex.get(endId);
    this.lastExpanded = 0;
    if (start === undefined || end === undefined) return null;
    if (start === end) return { edgeIds: [], distance: 0 };

    const { graph } = this;
    const from = arrival ? this.arrivalEdge(arrival, startId) : -1;
    const mask = graph.highwayMask(restrictedHighways);
    for (const id in incidentEdges) {
      for (const edge of this.edgesOf(id)) graph.setIncident(edge, incidentEdges[id]);
    }
    try {
      graph.beginSearch(end);
      return this.readRoute(this.run(start, end, from, mask));
    } finally {
      graph.clearIncidents();
    }
  }

  private run(start: number, end: number, arrival: number, mask: number): number {
    let outcome: ReturnType<SearchFunction>;
    try {
      outcome = this.search(this.graph, start, end, arrival, mask);
    } catch (err) {
      if (this.active === "typescript") throw err;
      this.search = flatSearch;
      this.active = "typescript";
      this.onFallback?.(`it trapped during a search: ${(err as Error).message}`);
      // A new search number voids whatever the trapped search left behind.
      this.graph.beginSearch(end);
      outcome = flatSearch(this.graph, start, end, arrival, mask);
    }
    this.lastExpanded = outcome.expanded;
    return outcome.last;
  }

  private readRoute(last: number): KernelRoute | null {
    if (last < 0) return null;
    const { graph, nodeIds } = this;
    const edgeIds: string[] = [];
    let distance = 0;
    for (let e = last; e !== -1; e = graph.edgeI[e * 8 + 5]) {
      edgeIds.push(`${nodeIds[graph.edgeFrom[e]]}-${nodeIds[this.endOf(e)]}`);
      distance += graph.edgeDistance[e];
    }
    edgeIds.reverse();
    return { edgeIds, distance };
  }

  private endOf(edge: number): number {
    return this.graph.edgeI[edge * 8 + 6] & NODE_MASK;
  }

  /**
   * Every edge with this id. An id is `<start node id>-<end node id>`, so the
   * ends are found by trying each dash (coordinates have minus signs too). Two
   * parallel ways between the same nodes share an id, and so an incident.
   */
  private edgesOf(id: string): number[] {
    const { firstEdge } = this.graph;
    for (let dash = id.indexOf("-", 1); dash !== -1; dash = id.indexOf("-", dash + 1)) {
      const from = this.nodeIndex.get(id.slice(0, dash));
      if (from === undefined) continue;
      const to = this.nodeIndex.get(id.slice(dash + 1));
      if (to === undefined) continue;
      const edges: number[] = [];
      for (let e = firstEdge[from]; e < firstEdge[from + 1]; e++) {
        if (this.endOf(e) === to) edges.push(e);
      }
      return edges;
    }
    return [];
  }

  private arrivalEdge(arrival: RouteArrival, startId: string): number {
    if (arrival.edgeId !== `${arrival.startId}-${startId}`) return -1;
    return this.edgesOf(arrival.edgeId)[0] ?? -1;
  }
}
