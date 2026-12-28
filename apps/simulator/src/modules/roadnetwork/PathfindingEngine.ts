/**
 * Main-thread A* pathfinding over the built graph, including the dynamic
 * incident-cost terms, turn penalties and turn bans, the LRU route cache, and
 * the per-edge connected-edge / fallback-edge lookups used by the movement hot
 * path.
 *
 * The search is EDGE-based: a state is "arrived at `edge.end` via `edge`", so
 * the cost of the turn onto the next edge (and whether it is banned) is exact
 * rather than depending on whichever predecessor happened to settle a node
 * first. The heuristic is still a per-node bound (of `edge.end`), and the turn
 * term is >= 0 and bans only delete transitions, so the ALT/haversine bound
 * stays admissible and consistent.
 *
 * Extracted from RoadNetwork (architecture review #6). The static per-edge base
 * cost is precomputed at graph-build time (see GraphBuilder); this engine only
 * applies the dynamic incident/signal terms during the relaxation loop, exactly
 * as before. The cost, turn, heuristic and heap-order rules are shared with the
 * worker kernels (`pathfinding/routeKernel`), which work on a
 * packed copy of the graph. This one, over the object graph, is the reference
 * they are tested against: the same request returns the same route everywhere.
 */

import type { Node, Edge, Route } from "../../types";
import { LRUCache, type CacheStats } from "../../utils/LRUCache";
import { runSliced, runToEnd, SLICE_MASK } from "../../utils/sliced";
import { applyDynamicCost, clampLearnedSpeed, clampWeatherFactor } from "../pathfinding/cost";
import { packRoads, type RoadTables } from "../pathfinding/roadTables";
import type { SpeedOverrideTable } from "../speedprofiles/SpeedProfileStore";
import { chord, EARTH_RADIUS_KM, spherePoint } from "../pathfinding/geo";
import { EdgeSearchScratch } from "../pathfinding/search";
import {
  DEFAULT_DRIVE_SIDE,
  isUTurnAllowed,
  turnCostHours,
  type DriveSide,
  type TurnNodeContext,
} from "../pathfinding/turns";
import { AltHeuristic, type AltIndexed, type LandmarkIndex } from "../pathfinding/landmarks";

export interface PathfindingEngineDeps {
  nodes: Map<string, Node>;
  edges: Map<string, Edge>;
  edgeBaseCost: Map<string, number>;
  connectedEdges: Map<string, Edge[]>;
  /** Arriving edge id -> ids of edges that may not follow it (from GraphBuilder). */
  turnBans: Map<string, Set<string>>;
  maxNetworkSpeed: number;
  /** Drive side for turn penalties; defaults to right-hand traffic. */
  driveSide?: DriveSide;
  /** ALT landmark tables from GraphBuilder; omit/null to use the haversine bound alone. */
  landmarks?: LandmarkIndex | null;
  /**
   * `SPEED_PROFILE_MAX_SPEED_RATIO` when learned speed profiles are enabled
   * (the landmarks/maxNetworkSpeed were built for it), null when disabled —
   * in which case {@link PathfindingEngine.setSpeedOverrides} is a no-op.
   */
  speedProfileRatio?: number | null;
}

/** Dense per-graph index stamped on nodes and edges for the typed-array search state. */
interface SearchIndexed {
  searchIndex?: number;
}

export class PathfindingEngine {
  private readonly nodes: Map<string, Node>;
  private readonly edgeBaseCost: Map<string, number>;
  private readonly connectedEdges: Map<string, Edge[]>;
  private readonly turnBans: Map<string, Set<string>>;
  private readonly driveSide: DriveSide;
  private readonly maxNetworkSpeed: number;
  private readonly speedProfileRatio: number | null;

  /**
   * Reusable ALT heuristic (null when landmark preprocessing is disabled).
   * A single instance is safe because `findRoute` is synchronous — the target
   * is re-pinned at the top of every search.
   */
  private readonly alt: AltHeuristic | null;
  private readonly landmarks: LandmarkIndex | null;
  private roadTables: RoadTables | null = null;
  /** Whether the ALT bound applies to the search currently in progress. */
  private altActive = false;

  /** Nodes expanded (heap pops that were not stale) by the last `findRoute` call. */
  private lastExpandedNodes = 0;

  // Incident-based edge cost penalties: edge ID → speedFactor (lowest wins; 0 = blocked)
  private incidentEdges: Map<string, number> = new Map();
  private cachedIncidentFingerprint: string | null = null;
  private incidentEdgesVersion = 0;

  /**
   * Global weather speed factor (fleetsim-all-1ajn.5), `(0, 1]`, 1 = no effect.
   * Unlike incidents this is network-wide rather than per-edge — see
   * `modules/weather/`. Composes with the incident factor multiplicatively in
   * {@link dynamicEdgeCost} (via `applyDynamicCost`), and never needs landmark
   * rebuilding: it only ever raises cost, so the static-cost heuristic stays a
   * valid lower bound (see the module note in `pathfinding/cost.ts`).
   */
  private weatherFactor = 1;

  // A* route cache — avoids recomputing identical start→end routes
  private routeCache: LRUCache<Route>;

  /** Every searchable edge by `searchIndex`; built on first search or first index lookup. */
  private searchEdges: Edge[] = [];
  /**
   * Effective base cost by `searchIndex`: `edgeBaseCost`, except for edges with
   * a learned speed in the active profile table (see {@link setSpeedOverrides}).
   */
  private searchBaseCost = new Float64Array(0);
  private indexed = false;
  /** Every searchable edge's index, grouped by end node; built on first use. */
  private inbound: { from: Int32Array; edges: Int32Array } | null = null;
  private scratch: EdgeSearchScratch | null = null;

  /** Clamped learned speed (km/h) by `searchIndex`; 0 = none. Allocated on first table. */
  private learnedSpeeds: Float32Array | null = null;
  /** Indices overridden by the active table, restored when it is replaced. */
  private overridden = new Int32Array(0);
  /** Bumped on every applied table; part of the route-cache key. */
  private profileVersion = 0;

  // Lazily-built cache of synthetic "U-turn" fallback edges (one per real edge).
  private fallbackEdges: Map<string, Edge> = new Map();

  constructor(deps: PathfindingEngineDeps, cacheOptions?: { maxSize?: number; ttlMs?: number }) {
    this.nodes = deps.nodes;
    this.edgeBaseCost = deps.edgeBaseCost;
    this.connectedEdges = deps.connectedEdges;
    this.turnBans = deps.turnBans;
    this.driveSide = deps.driveSide ?? DEFAULT_DRIVE_SIDE;
    this.maxNetworkSpeed = deps.maxNetworkSpeed;
    this.speedProfileRatio = deps.speedProfileRatio ?? null;
    this.landmarks = deps.landmarks ?? null;
    this.alt = deps.landmarks ? new AltHeuristic(deps.landmarks) : null;

    this.routeCache = new LRUCache<Route>({
      maxSize: cacheOptions?.maxSize ?? 500,
      ttlMs: cacheOptions?.ttlMs ?? 60_000,
      // Sliding expiry: frequently used routes stay cached
      updateAgeOnGet: true,
    });
  }

  public getConnectedEdges(edge: Edge): Edge[] {
    // Hot path (called every tick per vehicle): return the cached list computed
    // at graph-build time. Fall back to on-demand computation for synthetic
    // edges that are not part of the built graph (e.g. fallback U-turn edges).
    // Those share their original's id but end at its other end.
    const cached = this.connectedEdges.get(edge.id);
    if (cached && this.fallbackEdges.get(edge.id) !== edge) return cached;
    return edge.end.connections.filter((e) => e.end.id !== edge.start.id);
  }

  /**
   * Returns the synthetic reverse ("U-turn") edge for a dead-end edge — cached
   * per edge so the hot path allocates nothing after first use.
   */
  public getFallbackEdge(edge: Edge): Edge {
    let fallback = this.fallbackEdges.get(edge.id);
    if (!fallback) {
      fallback = {
        ...edge,
        start: edge.end,
        end: edge.start,
        bearing: (edge.bearing + 180) % 360,
        oneway: false,
      };
      this.fallbackEdges.set(edge.id, fallback);
    }
    return fallback;
  }

  /**
   * The arrival edge a search may be seeded with: a real graph edge (not a
   * synthetic U-turn fallback, which shares its original's id) ending at
   * `start`. Anything else is ignored, i.e. the search is unconstrained.
   */
  public validArrival(start: Node, arrival: Edge | null | undefined): Edge | null {
    if (!arrival || arrival.end.id !== start.id) return null;
    return this.edgeIndexOf(arrival) >= 0 ? arrival : null;
  }

  /**
   * Finds the shortest route between two nodes using A* pathfinding.
   * Returns null if no route exists between the nodes.
   *
   * @param arrival  The edge the vehicle is on when it reaches `start` (a
   *   moving vehicle routes from `currentEdge.end`). When given, the first
   *   expansion applies that edge's turn bans, U-turn rule and turn cost exactly
   *   as every later relaxation does. Ignored unless it ends at `start`.
   */
  public findRoute(start: Node, end: Node, arrival?: Edge | null): Route | null {
    const from = this.validArrival(start, arrival);
    // Check cache first
    const cacheKey = `${start.id}|${end.id}|${this.costFingerprint()}${PathfindingEngine.arrivalKey(from)}`;
    const cached = this.routeCache.get(cacheKey);
    if (cached) return { edges: [...cached.edges], distance: cached.distance };

    this.lastExpandedNodes = 0;
    if (start.id === end.id) {
      const empty: Route = { edges: [], distance: 0 };
      this.routeCache.set(cacheKey, empty);
      return { edges: [], distance: 0 };
    }

    // Typed-array state indexed by edge `searchIndex` (see pathfinding/search.ts).
    const scratch = this.getScratch();
    const search = scratch.begin();
    const { g, gStamp, closedStamp, prev, heap } = scratch;
    const edges = this.searchEdges;

    // Pin the ALT heuristic to this target. It stays inactive when landmarks are
    // disabled or when no landmark bounds this target, in which case the
    // heuristic degrades to exactly the previous haversine bound.
    this.altActive = this.alt ? this.alt.setTarget((end as Node & AltIndexed).altIndex) : false;

    // Seed with every usable edge out of the start node. Without an arrival
    // edge no turn is charged; with one, the turn onto each first edge is
    // filtered and priced exactly as in the relaxation loop below.
    const seedBans = from && this.turnBans.size > 0 ? this.turnBans.get(from.id) : undefined;
    const startTurn: TurnNodeContext = {
      degree: start.degree ?? start.connections.length,
      signalized: start.trafficSignal === true,
    };
    const startOut = start.connections.length;
    for (const edge of start.connections) {
      const i = (edge as Edge & SearchIndexed).searchIndex!;
      let turn = 0;
      if (from) {
        if (seedBans?.has(edge.id)) continue;
        const isUTurn = edge.end === from.start;
        if (isUTurn && !isUTurnAllowed(startTurn.degree, startOut)) continue;
        turn = turnCostHours(
          from.bearing,
          edge.bearing,
          isUTurn,
          !from.oneway,
          startTurn,
          this.driveSide
        );
      }
      const travelTime = this.dynamicEdgeCost(edge, i);
      if (travelTime < 0) continue;
      const cost = travelTime + turn;
      if (gStamp[i] === search && g[i] <= cost) continue;
      gStamp[i] = search;
      g[i] = cost;
      prev[i] = -1;
      heap.push(i, cost + this.cachedHeuristic(scratch, search, edge.end, end));
    }

    while (heap.size > 0) {
      const current = heap.pop();

      // Lazy deletion: a stale duplicate for an already-expanded edge. Any entry
      // that survives this check carries the edge's current best g.
      if (closedStamp[current] === search) continue;
      this.lastExpandedNodes++;

      const arrival = edges[current];
      const node = arrival.end;
      if (node.id === end.id) {
        const route = this.reconstructPath(current, prev);
        this.routeCache.set(cacheKey, route);
        return { edges: [...route.edges], distance: route.distance };
      }

      closedStamp[current] = search;
      const gCurrent = g[current];

      const bans = this.turnBans.size > 0 ? this.turnBans.get(arrival.id) : undefined;
      const turnNode: TurnNodeContext = {
        degree: node.degree ?? node.connections.length,
        signalized: node.trafficSignal === true,
      };
      const inTwoWay = !arrival.oneway;

      for (const edge of node.connections) {
        const j = (edge as Edge & SearchIndexed).searchIndex!;
        if (closedStamp[j] === search) continue;
        // OSM turn restriction resolved to this exact (arrival, edge) pair.
        if (bans !== undefined && bans.has(edge.id)) continue;
        const isUTurn = edge.end === arrival.start;
        if (isUTurn && !isUTurnAllowed(turnNode.degree, node.connections.length)) continue;

        const travelTime = this.dynamicEdgeCost(edge, j);
        if (travelTime < 0) continue;

        const tentativeCost =
          gCurrent +
          travelTime +
          turnCostHours(arrival.bearing, edge.bearing, isUTurn, inTwoWay, turnNode, this.driveSide);

        // Strictly better only (ties keep the first-found predecessor); matches
        // the worker-thread A* implementation.
        if (gStamp[j] !== search || tentativeCost < g[j]) {
          gStamp[j] = search;
          g[j] = tentativeCost;
          prev[j] = current;
          heap.push(j, tentativeCost + this.cachedHeuristic(scratch, search, edge.end, end));
        }
      }
    }
    return null;
  }

  /**
   * Lazily indexes every node and edge (insertion order — the worker assigns
   * the same order from the same GeoJSON) and allocates the search scratch.
   * Deferred to the first main-thread search because production routing mostly
   * runs in the worker pool.
   */
  private getScratch(): EdgeSearchScratch {
    if (this.scratch) return this.scratch;
    this.ensureIndexed();
    this.scratch = new EdgeSearchScratch(this.searchEdges.length, this.nodes.size);
    return this.scratch;
  }

  /** Stamps the dense node/edge indices and mirrors the base costs (idempotent). */
  private ensureIndexed(): void {
    if (!this.indexed) runToEnd(this.indexSteps());
  }

  /**
   * Indexes the graph and packs it for the workers now, in time slices (see
   * {@link runSliced}), so a map loaded while the server is live does not pay for
   * it on its first query.
   */
  public async indexSliced(): Promise<void> {
    if (!this.indexed) await runSliced(this.indexSteps());
    this.roadTables ??= await runSliced(this.packSteps());
  }

  private *indexSteps(): Generator<void, void> {
    let nodeIndex = 0;
    const edges: Edge[] = [];
    for (const node of this.nodes.values()) {
      (node as Node & SearchIndexed).searchIndex = nodeIndex++;
      for (const edge of node.connections) {
        (edge as Edge & SearchIndexed).searchIndex = edges.length;
        edges.push(edge);
      }
      if ((nodeIndex & SLICE_MASK) === 0) yield;
    }
    const baseCost = new Float64Array(edges.length);
    for (let i = 0; i < edges.length; i++) {
      baseCost[i] = this.edgeBaseCost.get(edges[i].id) ?? 0;
      if ((i & SLICE_MASK) === 0) yield;
    }
    // A synchronous call may have completed the index while a sliced run was
    // paused; the result is the same either way, so keep the first.
    if (this.indexed) return;
    this.searchEdges = edges;
    this.searchBaseCost = baseCost;
    this.indexed = true;
  }

  /** Roads that end at `node`. The table behind it takes one pass over the graph, once. */
  public getRoadsInto(node: Node): Edge[] {
    this.ensureIndexed();
    this.inbound ??= this.groupByEnd();
    const { from, edges } = this.inbound;
    const index = (node as Node & SearchIndexed).searchIndex ?? -1;
    const roads: Edge[] = [];
    for (let i = from[index]; i < from[index + 1]; i++) roads.push(this.searchEdges[edges[i]]);
    return roads;
  }

  private groupByEnd() {
    const { searchEdges } = this;
    const from = new Int32Array(this.nodes.size + 1);
    const endOf = (edge: Edge) => (edge.end as Node & SearchIndexed).searchIndex as number;
    for (const edge of searchEdges) from[endOf(edge)]++;
    for (let i = 1; i < from.length; i++) from[i] += from[i - 1];
    // Filled from the back, which moves each entry to the start of its group.
    const edges = new Int32Array(searchEdges.length);
    for (let i = searchEdges.length - 1; i >= 0; i--) edges[--from[endOf(searchEdges[i])]] = i;
    return { from, edges };
  }

  /** The graph written down for the workers, which read nothing else of the map. */
  public getRoadTables(): RoadTables {
    this.roadTables ??= runToEnd(this.packSteps());
    return this.roadTables;
  }

  private packSteps(): Generator<void, RoadTables> {
    return packRoads(this.nodes, {
      turnBans: this.turnBans,
      driveSide: this.driveSide,
      maxNetworkSpeed: this.maxNetworkSpeed,
      landmarks: this.landmarks,
    });
  }

  // ─── Learned speed profiles (fleetsim-all-1ajn.4) ─────────────────

  /** Number of searchable edges (the dense index range). */
  public get edgeCount(): number {
    this.ensureIndexed();
    return this.searchEdges.length;
  }

  /**
   * Dense index of a graph edge — node insertion order, then each node's
   * connections, exactly the order of the worker's `RoadTables` — or -1
   * for an edge that is not part of the graph (e.g. a synthetic U-turn fallback,
   * which is a spread copy and so carries its original's stamp).
   */
  public edgeIndexOf(edge: Edge): number {
    this.ensureIndexed();
    const i = (edge as Edge & SearchIndexed).searchIndex;
    return i !== undefined && this.searchEdges[i] === edge ? i : -1;
  }

  /** Dense index, in insertion order, of the graph's node with this id, or -1. */
  public nodeIndexOf({ id }: Node): number {
    this.ensureIndexed();
    return (this.nodes.get(id) as (Node & SearchIndexed) | undefined)?.searchIndex ?? -1;
  }

  public edgeAt(index: number): Edge | undefined {
    this.ensureIndexed();
    return this.searchEdges[index];
  }

  /**
   * Replaces the active learned-speed table: listed edges are priced at their
   * clamped learned speed (see `pathfinding/cost.ts`), every edge of the previous
   * table goes back to its static base cost. Returns false (and changes nothing)
   * when speed profiles are disabled for this graph.
   */
  public setSpeedOverrides(table: SpeedOverrideTable): boolean {
    const ratio = this.speedProfileRatio;
    if (ratio === null) return false;
    this.ensureIndexed();
    const edges = this.searchEdges;
    if (!this.learnedSpeeds) this.learnedSpeeds = new Float32Array(edges.length);
    const learned = this.learnedSpeeds;
    for (const i of this.overridden) {
      learned[i] = 0;
      this.searchBaseCost[i] = this.edgeBaseCost.get(edges[i].id) ?? 0;
    }
    const applied: number[] = [];
    for (let k = 0; k < table.indices.length; k++) {
      const i = table.indices[k];
      const edge = edges[i];
      if (!edge || !(table.speeds[k] > 0)) continue;
      const speed = clampLearnedSpeed(table.speeds[k], edge.freeFlowSpeed ?? edge.maxSpeed, ratio);
      learned[i] = speed;
      this.searchBaseCost[i] = edge.distance / speed;
      applied.push(i);
    }
    this.overridden = Int32Array.from(applied);
    this.profileVersion++;
    return true;
  }

  /** The clamped learned speed the search currently prices `edge` at, if any. */
  public learnedSpeedKmh(edge: Edge): number | undefined {
    if (!this.learnedSpeeds) return undefined;
    const i = this.edgeIndexOf(edge);
    const speed = i >= 0 ? this.learnedSpeeds[i] : 0;
    return speed > 0 ? speed : undefined;
  }

  /** Version of the active learned-speed table (0 = none applied yet). */
  public get speedProfileVersion(): number {
    return this.profileVersion;
  }

  /**
   * Everything besides start/end that changes a route: incidents, the active
   * learned-speed table, and the weather factor. Used in route-cache keys;
   * identical to {@link incidentFingerprint} until a profile table is applied
   * or a non-default weather factor is set.
   */
  public costFingerprint(): string {
    const incidents = this.incidentFingerprint();
    let fp = this.profileVersion === 0 ? incidents : `${incidents}#p${this.profileVersion}`;
    // The exact factor the cost uses: a rounded key would serve a route
    // computed under a different factor (weather scales edge time but not node
    // delays / turn costs, so the optimum can move). Live readings come from a
    // handful of discrete condition buckets, so this does not fragment the cache.
    if (this.weatherFactor !== 1) fp += `#w${this.weatherFactor}`;
    return fp;
  }

  /** Route-cache key suffix for an (already validated) arrival edge. */
  public static arrivalKey(arrival: Edge | null): string {
    return arrival ? `|a:${arrival.id}` : "";
  }

  /** {@link calculateHeuristic}, memoized per node for the current search. */
  private cachedHeuristic(
    scratch: EdgeSearchScratch,
    search: number,
    from: Node,
    to: Node
  ): number {
    const i = (from as Node & SearchIndexed).searchIndex!;
    if (scratch.hStamp[i] === search) return scratch.h[i];
    const h = this.calculateHeuristic(from, to);
    scratch.hStamp[i] = search;
    scratch.h[i] = h;
    return h;
  }

  /**
   * An edge's travel time with the dynamic incident / node-control terms
   * applied, or -1 when the edge cannot be used (closure or impassable).
   */
  private dynamicEdgeCost(edge: Edge, index: number): number {
    // Apply incident-based edge cost penalties
    const incidentFactor =
      this.incidentEdges.size > 0 ? this.incidentEdges.get(edge.id) : undefined;
    if (incidentFactor !== undefined && incidentFactor === 0) return -1; // closure — skip edge

    // Skip impassable roads (smoothnessFactor === 0)
    if (edge.smoothnessFactor === 0) return -1;

    // Static base cost was precomputed at graph-build time; only the dynamic
    // incident/signal/weather terms are applied here in the hot relaxation loop.
    // (Mirrored into a typed array by searchIndex to skip the string-keyed Map.)
    const baseTravelTime = this.searchBaseCost[index];
    return applyDynamicCost(
      baseTravelTime,
      incidentFactor,
      edge.nodeDelayH ?? 0,
      this.weatherFactor
    );
  }

  /**
   * The turn cost (hours) the search charges for leaving `from.end` onto `to`
   * — the same value `findRoute` adds, so ETA estimates over a returned route
   * agree with the search. 0 when the edges are not consecutive.
   */
  public turnCostHours(from: Edge, to: Edge): number {
    if (from.end.id !== to.start.id) return 0;
    const node = from.end;
    return turnCostHours(
      from.bearing,
      to.bearing,
      to.end.id === from.start.id,
      !from.oneway,
      { degree: node.degree ?? node.connections.length, signalized: node.trafficSignal === true },
      this.driveSide
    );
  }

  /** Turn bans (arriving edge id -> banned next edge ids). */
  public get bans(): Map<string, Set<string>> {
    return this.turnBans;
  }

  /** Clock behind the route cache's TTL (wall time unless replaced). */
  public setTimeSource(now: () => number): void {
    this.routeCache.setTimeSource(now);
  }

  /** Clear all cached routes. */
  public clearRouteCache(): void {
    this.routeCache.clear();
  }

  /** Return hit/miss statistics for the route cache. */
  public routeCacheStats(): CacheStats {
    return this.routeCache.stats();
  }

  /** Look up a cached route by its full cache key (used by the async/worker path). */
  public getCachedRoute(cacheKey: string): Route | null {
    const cached = this.routeCache.get(cacheKey);
    if (cached) return { edges: [...cached.edges], distance: cached.distance };
    return null;
  }

  /** Store a route under a cache key (used by the async/worker path). */
  public setCachedRoute(cacheKey: string, route: Route): void {
    this.routeCache.set(cacheKey, route);
  }

  /** The current incident edge speed factors (undefined when none are set). */
  public get incidents(): Map<string, number> {
    return this.incidentEdges;
  }

  /** Replace incident edge speed factors. Cache invalidation is via the fingerprint key. */
  public setIncidentEdges(edgeSpeedFactors: Map<string, number>): void {
    this.incidentEdges = edgeSpeedFactors;
    this.cachedIncidentFingerprint = null;
    this.incidentEdgesVersion++;
  }

  /** Clear all incident edge data. Cache invalidation is via the fingerprint key. */
  public clearIncidentEdges(): void {
    // A new map, not clear(): searches still queued hold the old one.
    this.incidentEdges = new Map();
    this.cachedIncidentFingerprint = null;
    this.incidentEdgesVersion++;
  }

  /** Bumped whenever the incident edges change, so a cached price can tell it is stale. */
  public get incidentVersion(): number {
    return this.incidentEdgesVersion;
  }

  /** Current weather speed factor (1 = no effect). See the field's doc comment. */
  public getWeatherFactor(): number {
    return this.weatherFactor;
  }

  /**
   * Sets the global weather speed factor, clamped to `(0, 1]` — see
   * {@link clampWeatherFactor}. Cache invalidation is via the fingerprint key
   * ({@link costFingerprint}), exactly like incidents/profile version.
   */
  public setWeatherFactor(factor: number): void {
    this.weatherFactor = clampWeatherFactor(factor);
  }

  /**
   * Compute a lightweight fingerprint of the current incident edges for cache
   * keying. Includes the speed factor per edge so a factor change on the same
   * edge set invalidates cached routes.
   */
  public incidentFingerprint(): string {
    if (this.cachedIncidentFingerprint !== null) return this.cachedIncidentFingerprint;
    if (this.incidentEdges.size === 0) {
      this.cachedIncidentFingerprint = "";
    } else {
      this.cachedIncidentFingerprint = Array.from(this.incidentEdges.entries())
        .map(([id, factor]) => `${id}:${factor}`)
        .sort()
        .join(",");
    }
    return this.cachedIncidentFingerprint;
  }

  private reconstructPath(last: number, prev: Int32Array): Route {
    const reversedPath: Edge[] = [];
    let totalDistance = 0;

    for (let i = last; i !== -1; i = prev[i]) {
      const edge = this.searchEdges[i];
      reversedPath.push(edge);
      totalDistance += edge.distance;
    }
    reversedPath.reverse();

    return { edges: reversedPath, distance: totalDistance };
  }

  /**
   * Search states expanded by the most recent `findRoute` call — the number of
   * heap pops that were not stale duplicates. States are edges (see the module
   * header), so this counts arrivals, not distinct nodes. Exposed so tests can
   * assert that the ALT heuristic actually shrinks the search, not just that it
   * stays correct.
   */
  public get expandedNodes(): number {
    return this.lastExpandedNodes;
  }

  private calculateHeuristic(from: Node, to: Node): number {
    // Optimistic estimate: straight-line distance at max possible speed in this
    // network, measured exactly as the worker kernels do (see pathfinding/geo.ts).
    const radius = EARTH_RADIUS_KM / this.maxNetworkSpeed;
    const [ax, ay, az] = spherePoint(from.coordinates[0], from.coordinates[1], radius);
    const [bx, by, bz] = spherePoint(to.coordinates[0], to.coordinates[1], radius);
    const geographic = chord(ax - bx, ay - by, az - bz);
    if (!this.altActive) return geographic;

    // The ALT triangle-inequality bound is usually far tighter than the
    // straight-line one (maxNetworkSpeed is the network-wide maximum, so the
    // geographic bound is very loose). Both are admissible and consistent, and
    // the max of two consistent heuristics is consistent — so taking the larger
    // is safe and strictly better.
    const landmark = this.alt!.bound((from as Node & AltIndexed).altIndex ?? -1);
    return landmark > geographic ? landmark : geographic;
  }
}
