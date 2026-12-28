/**
 * What a pathfinding worker answers route requests with: the road graph and a way to
 * search it.
 *
 * `PATHFINDING_KERNEL` picks the search: a contraction hierarchy (`./cch`) or A*
 * (`./flatSearch`), each in Blood (WebAssembly) or TypeScript. All of them find the
 * cheapest route. Between equally cheap ones the two A* kernels choose alike, and
 * so do the two hierarchy searches. When the WebAssembly one cannot be loaded, or
 * traps during a search, its TypeScript twin takes over for the rest of the
 * worker's life. After a trap it carries on over the same memory, and answers the
 * very request that failed.
 */

import { loadBloodKernel } from "./bloodKernel";
import { HierarchyRoutes } from "./cch/hierarchyRoutes";
import type { CchTables } from "./cch/cch";
import { FlatGraph } from "./flatGraph";
import { flatSearch, type SearchFunction } from "./flatSearch";
import { RoadGraph, type RouteIncidents } from "./roadGraph";
import { NODE_MASK, type RoadTables } from "./roadTables";

/** Values of `PATHFINDING_KERNEL`. */
export const PATHFINDING_KERNELS = [
  "hierarchy",
  "hierarchy-typescript",
  "blood",
  "typescript",
] as const;
export type PathfindingKernel = (typeof PATHFINDING_KERNELS)[number];

/** Used when a worker or pool is created without an explicit choice. */
export const DEFAULT_PATHFINDING_KERNEL: PathfindingKernel = "hierarchy";

/** Whether a kernel searches a contraction hierarchy, which has no use for landmarks. */
export function usesHierarchy(kernel: PathfindingKernel): boolean {
  return kernel === "hierarchy" || kernel === "hierarchy-typescript";
}

export interface RouteKernelOptions {
  kernel: PathfindingKernel;
  /** The compiled Blood kernels; not read for the TypeScript ones. */
  wasmPath: string;
  /** `SPEED_PROFILE_MAX_SPEED_RATIO`, or null without learned speeds. */
  speedProfileRatio: number | null;
  /** The hierarchy of these roads, when another worker has prepared it. */
  hierarchy?: CchTables;
  /** Told why, at most once, when Blood was asked for and TypeScript is used. */
  onFallback?: (reason: string) => void;
}

export interface KernelRoute {
  edges: number[];
  distance: number;
}

export class RouteKernel {
  readonly graph: RoadGraph;
  readonly hierarchy: HierarchyRoutes | null = null;
  private readonly flat: FlatGraph | null = null;
  private search: SearchFunction = flatSearch;
  private active: PathfindingKernel = "typescript";
  private readonly onFallback: ((reason: string) => void) | undefined;
  private lastExpanded = 0;

  constructor(
    private readonly roads: RoadTables,
    options: RouteKernelOptions
  ) {
    const { kernel, wasmPath, speedProfileRatio, onFallback } = options;
    this.onFallback = onFallback;
    if (usesHierarchy(kernel)) {
      this.graph = new RoadGraph(roads, speedProfileRatio);
      this.hierarchy = new HierarchyRoutes(this.graph, {
        wasmPath: kernel === "hierarchy" ? wasmPath : null,
        tables: options.hierarchy,
        onFallback,
      });
      return;
    }
    if (kernel === "blood") {
      try {
        const blood = loadBloodKernel(wasmPath, roads, speedProfileRatio);
        this.search = blood.search;
        this.active = "blood";
        this.graph = this.flat = blood.graph;
        return;
      } catch (err) {
        onFallback?.(`could not load it: ${(err as Error).message}`);
      }
    }
    this.graph = this.flat = new FlatGraph(roads, speedProfileRatio);
  }

  /** The kernel in use, which is not the one asked for after a fallback. */
  get kernel(): PathfindingKernel {
    if (!this.hierarchy) return this.active;
    return this.hierarchy.usesBlood ? "hierarchy" : "hierarchy-typescript";
  }

  /** Edges expanded by the last search, or states of the hierarchy visited. */
  get expanded(): number {
    return this.lastExpanded;
  }

  /**
   * The cheapest route between two nodes, or null when there is none. An `arrival`
   * edge that does not end at the start leaves the search unconstrained, as in
   * `PathfindingEngine`.
   */
  findRoute(
    start: number,
    end: number,
    incidents?: RouteIncidents,
    restrictedHighways?: string[],
    arrival = -1
  ): KernelRoute | null {
    this.lastExpanded = 0;
    if (start === end) return { edges: [], distance: 0 };

    const from = arrival >= 0 && this.endOf(arrival) === start ? arrival : -1;
    const mask = this.graph.highwayMask(restrictedHighways);
    if (this.hierarchy) {
      const route = this.hierarchy.route(start, end, from, mask, incidents);
      this.lastExpanded = this.hierarchy.visited;
      return route && this.describe(route);
    }
    const graph = this.flat as FlatGraph;
    incidents?.edges.forEach((edge, i) => graph.setIncident(edge, incidents.factors[i]));
    try {
      graph.beginSearch(end);
      return this.readRoute(graph, this.run(graph, start, end, from, mask));
    } finally {
      graph.clearIncidents();
    }
  }

  private run(graph: FlatGraph, start: number, end: number, arrival: number, mask: number): number {
    let outcome: ReturnType<SearchFunction>;
    try {
      outcome = this.search(graph, start, end, arrival, mask);
    } catch (err) {
      if (this.active === "typescript") throw err;
      this.search = flatSearch;
      this.active = "typescript";
      this.onFallback?.(`it trapped during a search: ${(err as Error).message}`);
      // A new search number voids whatever the trapped search left behind.
      graph.beginSearch(end);
      outcome = flatSearch(graph, start, end, arrival, mask);
    }
    this.lastExpanded = outcome.expanded;
    return outcome.last;
  }

  private readRoute(graph: FlatGraph, last: number): KernelRoute | null {
    if (last < 0) return null;
    const route: number[] = [];
    for (let e = last; e !== -1; e = graph.edgeI[e * 8 + 5]) route.push(e);
    return this.describe(route.reverse());
  }

  private describe(edges: number[]): KernelRoute {
    const { edgeDistance } = this.roads;
    let distance = 0;
    // From the end, as the main-thread search adds them up: equal to the last bit.
    for (let i = edges.length - 1; i >= 0; i--) distance += edgeDistance[edges[i]];
    return { edges, distance };
  }

  private endOf(edge: number): number {
    return this.roads.edgeEnd[edge] & NODE_MASK;
  }
}
