/**
 * Route searches on a packed graph through a contraction hierarchy ({@link "./cch"}).
 *
 * The hierarchy itself is built once per map. What changes while the simulator
 * runs is the price of its arcs, one set per combination of barred road classes.
 * Requests carry the conditions they are to be searched under, so before each
 * search the prices are brought from the conditions of the previous one to those
 * of this one, and only what differs is worked out again.
 *
 * The search runs in Blood (WebAssembly) or, when asked for or when that cannot be
 * loaded or traps, in TypeScript, over the same data and with the same result.
 */

import type { FlatGraph } from "../flatGraph";
import { type BloodCch, loadBloodCch } from "./bloodQuery";
import { CchMetric, CchTopology } from "./cch";
import { CchRouter } from "./query";

/**
 * Price sets kept, one per combination of barred road classes. The vehicle types
 * need two; asking for more than fit replaces the one unused for longest.
 */
export const MAX_PRICE_SETS = 4;

/**
 * Share of the edges that may change before a price set is worked out anew. With
 * one in a hundred, spread over the map, both take about as long; changes close
 * together are refreshed faster than that.
 */
const REFRESH_SHARE = 0.01;

interface PriceSet {
  metric: CchMetric;
  /** Edges whose cost has changed since the set was priced. */
  changed: number[];
  /** Too many of them: the whole set has to be priced again. */
  stale: boolean;
}

export interface HierarchyRoutesOptions {
  /** The compiled Blood module, or null to search in TypeScript. */
  wasmPath: string | null;
  /** Told why, at most once, when Blood was asked for and TypeScript is used. */
  onFallback?: (reason: string) => void;
}

export class HierarchyRoutes {
  /** States visited by the last search. */
  visited = 0;
  private readonly topology: CchTopology;
  private readonly router: CchRouter;
  private readonly blood: BloodCch | null;
  private readonly onFallback: ((reason: string) => void) | undefined;
  /** By barred classes, the one unused for longest first. */
  private readonly sets = new Map<number, PriceSet>();
  /** What the price sets take each edge to cost. */
  private readonly costs: Float64Array;
  private readonly refreshLimit: number;
  private version: number;
  private incidents: Record<string, number> = {};
  private incidentEdges: number[] = [];

  /** @param edgesOf  The edges with a given id, of which parallel roads share one. */
  constructor(
    private readonly graph: FlatGraph,
    private readonly edgesOf: (id: string) => number[],
    { wasmPath, onFallback }: HierarchyRoutesOptions
  ) {
    this.onFallback = onFallback;
    this.topology = new CchTopology(graph);
    this.blood = wasmPath === null ? null : this.loadBlood(wasmPath);
    this.router = new CchRouter(graph, this.topology, this.blood?.scratch, this.blood?.search);
    this.version = graph.costVersion;
    this.costs = new Float64Array(graph.edgeCount);
    for (let e = 0; e < graph.edgeCount; e++) this.costs[e] = graph.edgeF[e * 4];
    this.refreshLimit = Math.ceil(graph.edgeCount * REFRESH_SHARE);
    // Most vehicles may use every road, so the first request finds this one ready.
    this.metricFor(0);
  }

  /** Whether searches run in Blood. */
  get usesBlood(): boolean {
    return this.router.usesBlood;
  }

  /** Edge indices of the cheapest route between two different nodes, or null. */
  route(
    start: number,
    target: number,
    arrival: number,
    mask: number,
    incidents: Record<string, number> = {}
  ): number[] | null {
    this.applyConditions(incidents);
    const metric = this.metricFor(mask);
    let route: number[] | null;
    try {
      route = this.router.route(metric, start, target, arrival);
    } catch (err) {
      if (!this.router.useTypeScript()) throw err;
      this.onFallback?.(`it trapped during a search: ${(err as Error).message}`);
      route = this.router.route(metric, start, target, arrival);
    }
    this.visited = this.router.visited;
    return route;
  }

  private loadBlood(wasmPath: string): BloodCch | null {
    try {
      return loadBloodCch(wasmPath, this.topology, MAX_PRICE_SETS);
    } catch (err) {
      this.onFallback?.(`could not load it: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Puts these incidents on the graph in place of the previous ones and notes
   * which edges cost something else than the price sets assume. Weather and
   * learned speeds were set on the graph already, which its version tells.
   */
  private applyConditions(wanted: Record<string, number>): void {
    const { graph, costs } = this;
    const repriced = this.version !== graph.costVersion;
    if (!repriced && sameIncidents(wanted, this.incidents)) return;

    const previous = this.incidentEdges;
    graph.clearIncidents();
    this.incidentEdges = [];
    for (const id in wanted) {
      for (const edge of this.edgesOf(id)) {
        graph.setIncident(edge, wanted[id]);
        this.incidentEdges.push(edge);
      }
    }
    this.incidents = wanted;
    this.version = graph.costVersion;

    const changed: number[] = [];
    const compare = (edge: number) => {
      const cost = graph.edgeF[edge * 4];
      if (cost === costs[edge]) return;
      costs[edge] = cost;
      changed.push(edge);
    };
    if (repriced) for (let e = 0; e < graph.edgeCount; e++) compare(e);
    else {
      previous.forEach(compare);
      this.incidentEdges.forEach(compare);
    }
    for (const set of this.sets.values()) {
      if (set.stale) continue;
      if (set.changed.length + changed.length > this.refreshLimit) {
        set.stale = true;
        set.changed = [];
      } else {
        set.changed.push(...changed);
      }
    }
  }

  /** The prices for vehicles barred from the classes in `mask`, up to date. */
  private metricFor(mask: number): CchMetric {
    let set = this.sets.get(mask);
    if (set) {
      if (set.stale) set.metric.customize();
      else if (set.changed.length > 0) set.metric.update(set.changed);
      set.stale = false;
      set.changed = [];
      this.sets.delete(mask);
    } else {
      set = { metric: this.newMetric(mask), changed: [], stale: false };
    }
    this.sets.set(mask, set);
    return set.metric;
  }

  private newMetric(mask: number): CchMetric {
    if (this.sets.size < MAX_PRICE_SETS) {
      return new CchMetric(this.graph, this.topology, mask, this.blood?.prices[this.sets.size]);
    }
    const [unused, { metric }] = this.sets.entries().next().value!;
    this.sets.delete(unused);
    metric.customize(mask);
    return metric;
  }
}

function sameIncidents(a: Record<string, number>, b: Record<string, number>): boolean {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => a[id] === b[id]);
}
