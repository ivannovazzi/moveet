import path from "path";
import { RoadNetwork, type RoadNetworkOptions } from "../../modules/RoadNetwork";
import type { RouteIncidents } from "../../modules/pathfinding/roadGraph";
import type { RoadTables } from "../../modules/pathfinding/roadTables";
import {
  type KernelRoute,
  type PathfindingKernel,
  RouteKernel,
} from "../../modules/pathfinding/routeKernel";
import type { Edge } from "../../types";

const WASM = path.join(__dirname, "..", "..", "..", "kernel", "pathfinding.wasm");

/** Speed factors of single edges, by number, in the form a request carries them. */
export function incidentsOn(factors: Iterable<readonly [edge: number, factor: number]>) {
  const entries = [...factors];
  return {
    edges: Int32Array.from(entries, ([edge]) => edge),
    factors: Float64Array.from(entries, ([, factor]) => factor),
  } satisfies RouteIncidents;
}

/** The roads of a network as a pathfinding worker gets them. */
export function roadTablesOf(network: RoadNetwork): RoadTables {
  return network["pathfinding"].getRoadTables();
}

/** A map file as a pathfinding worker sees it, without starting one. */
export class WorkerGraph {
  readonly roads: RoadTables;
  readonly nodeIds: string[];
  readonly edges: Edge[];
  private readonly speedProfileRatio: number | null;
  private astar: RouteKernel | undefined;

  constructor(file: string, options: RoadNetworkOptions = {}) {
    const network = new RoadNetwork(file, options);
    this.roads = roadTablesOf(network);
    this.nodeIds = [...network["nodes"].keys()];
    this.edges = Array.from({ length: network.edgeCount }, (_, i) => network.edgeAt(i)!);
    this.speedProfileRatio = options.speedProfileRatio ?? null;
  }

  /** What a worker would search with. Falling back is an error unless it is expected. */
  kernel(
    kernel: PathfindingKernel,
    onFallback = (reason: string): void => {
      throw new Error(`${kernel} fell back: ${reason}`);
    },
    wasmPath = WASM
  ): RouteKernel {
    const { speedProfileRatio } = this;
    return new RouteKernel(this.roads, { kernel, wasmPath, speedProfileRatio, onFallback });
  }

  /** The A* kernel behind {@link findRoute}. */
  get search(): RouteKernel {
    this.astar ??= this.kernel("blood");
    return this.astar;
  }

  /** A route by ids; `arrivalId` is the edge a moving vehicle reaches the start on. */
  findRoute(startId: string, endId: string, restricted?: string[], arrivalId?: string) {
    const arrival = this.edges.findIndex((edge) => edge.id === arrivalId);
    const [start, end] = [startId, endId].map((id) => this.nodeIds.indexOf(id));
    return this.named(this.search.findRoute(start, end, undefined, restricted, arrival));
  }

  private named(route: KernelRoute | null) {
    return route && { ...route, edgeIds: route.edges.map((edge) => this.edges[edge].id) };
  }
}
