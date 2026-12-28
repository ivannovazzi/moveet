import fs from "fs";
import type { FeatureCollection } from "geojson";
import type { Node, Edge, Route, HeatZoneFeature, POI, BoundingBox, HighwayType } from "../types";
import { HEAT_ZONE_DEFAULTS, MAX_STOP_SNAP_KM } from "../constants";
import { config } from "../utils/config";
import { calculateDistance } from "../utils/helpers";
import type { TrafficProfile } from "../utils/trafficProfiles";
import type { CacheStats } from "../utils/LRUCache";
import { HeatZoneManager } from "./HeatZoneManager";
import {
  PathfindingPool,
  missingWorkerBundle,
  type PathfindingWorkerFactory,
  type RouteRequestOptions,
} from "./PathfindingPool";
import type { Rng } from "../utils/rng";
import { GraphBuilder, type BuiltNetwork, type SpeedLimitSign } from "./roadnetwork/GraphBuilder";
import { buildGraphOffThread, type BuildOffThreadOptions } from "./roadnetwork/buildOffThread";
import { driveSideOf } from "./roadnetwork/driveSide";
import { SpatialIndex, type NearestEdge } from "./roadnetwork/SpatialIndex";
import { findClosurePockets, NO_POCKETS, type ClosurePockets } from "./roadnetwork/closurePockets";
import { PathfindingEngine } from "./roadnetwork/PathfindingEngine";
import type { Road } from "./roadnetwork/types";
import type { RouteIncidents } from "./pathfinding/roadGraph";
import { type PathfindingKernel, usesHierarchy } from "./pathfinding/routeKernel";
import type { DriveSide } from "./pathfinding/turns";
import type { SpeedOverrideTable } from "./speedprofiles/SpeedProfileStore";
import EventEmitter from "events";

/**
 * Speed left on a closed road for a vehicle that is already on it. Routing never
 * enters a closure, but one caught inside has to be able to creep out: at zero it
 * would stay there until the incident cleared.
 */
const CLOSURE_CRAWL_FACTOR = 0.1;

/** Construction-time knobs for {@link RoadNetwork}. */
export interface RoadNetworkOptions {
  /** Route-cache capacity (see {@link PathfindingEngine}). */
  maxSize?: number;
  /** Route-cache entry TTL in ms. */
  ttlMs?: number;
  /**
   * ALT landmarks to precompute; `0` disables the preprocessing and restores
   * the pre-ALT haversine heuristic. Defaults to `config.pathfindingLandmarks`
   * (the parsed, clamped `PATHFINDING_LANDMARKS`) when the workers search with A*,
   * and to none with a contraction hierarchy, which has no use for them.
   */
  landmarkCount?: number;
  /**
   * Per-highway-class free-flow factors. Defaults to `config.freeFlowFactors`
   * (the parsed `FREE_FLOW_FACTORS`); the pool workers get the resulting costs.
   */
  freeFlowFactors?: Record<HighwayType, number>;
  /**
   * Side of the road traffic keeps to. Defaults to `config.driveSide` (the parsed
   * `DRIVE_SIDE`), and without that to what is usual where the map is.
   */
  driveSide?: DriveSide;
  /**
   * `SPEED_PROFILE_MAX_SPEED_RATIO` when learned speed profiles are enabled, or
   * null when they are disabled. Defaults to the parsed config
   * (`SPEED_PROFILES_ENABLED`); threaded to the pool workers too.
   */
  speedProfileRatio?: number | null;
  /**
   * How the pool workers search. Defaults to `config.pathfindingKernel`
   * (the parsed `PATHFINDING_KERNEL`). The main-thread search has only one.
   */
  pathfindingKernel?: PathfindingKernel;
  /**
   * Hold every asynchronous route until {@link RoadNetwork.settleRouting}, which
   * delivers them in the order they were asked for. Set by the headless runs;
   * nothing is ever delivered without that call.
   */
  lockstepRouting?: boolean;
  /** Starts the pathfinding workers; tests replace it. */
  createWorker?: PathfindingWorkerFactory;
}

/** {@link RoadNetworkOptions} graph settings with the config defaults applied. */
function resolveGraphSettings(options?: RoadNetworkOptions) {
  const pathfindingKernel = options?.pathfindingKernel ?? config.pathfindingKernel;
  return {
    landmarkCount:
      options?.landmarkCount ??
      (usesHierarchy(pathfindingKernel) ? 0 : config.pathfindingLandmarks),
    freeFlowFactors: options?.freeFlowFactors ?? config.freeFlowFactors,
    driveSide: options?.driveSide ?? config.driveSide,
    speedProfileRatio:
      options?.speedProfileRatio !== undefined
        ? options.speedProfileRatio
        : config.speedProfilesEnabled
          ? config.speedProfileMaxSpeedRatio
          : null,
    pathfindingKernel,
  };
}

/**
 * RoadNetwork is a thin facade over four cohesive collaborators (architecture
 * review #6):
 *
 *  - {@link GraphBuilder}      builds the graph (nodes/edges/roads/connected
 *                              edges/base costs/turn bans/ALT landmark
 *                              tables) and eagerly derives the POI /
 *                              speed-limit / LineString-only collections from
 *                              the raw GeoJSON.
 *  - {@link SpatialIndex}      grid + sector indexes, nearest-node and random
 *                              node/edge/POI-node queries, bbox.
 *  - {@link PathfindingEngine} main-thread A*, incident + turn costs and the LRU
 *                              route cache, plus connected/fallback-edge lookups.
 *  - {@link PathfindingPool}   worker-thread route searches (lazy-initialized).
 *
 * The raw FeatureCollection is parsed, fed to the builder, and then RELEASED so
 * the ~22 MB blob can be garbage-collected (architecture review #5). Everything
 * the runtime needs is derived into owned structures during build; nothing
 * re-scans the raw collection afterwards.
 *
 * The public surface (class, constructor signature, methods, EventEmitter
 * behaviour) is unchanged so this remains a drop-in for all callers.
 */
export class RoadNetwork extends EventEmitter {
  // Graph structures. `nodes` and `edges` are kept as private fields (and shared
  // by reference with the collaborators) because the test suite reaches into
  // them directly via @ts-expect-error.
  private nodes: Map<string, Node>;
  private edges: Map<string, Edge>;
  private roads: Map<string, Road>;

  private spatial: SpatialIndex;
  private pathfinding: PathfindingEngine;

  // Eagerly-derived, data-backed collections (the raw FeatureCollection is
  // released after build, so these are the source of truth at runtime).
  private pois: POI[];
  private speedLimits: SpeedLimitSign[];
  private lineStringFeatures: FeatureCollection;

  private heatZoneManager: HeatZoneManager = new HeatZoneManager();
  private heatZoneClock: () => number = Date.now;

  // Worker-thread pathfinding pool (lazy-initialized)
  private pathfindingPool: PathfindingPool | null = null;
  private geojsonPath: string;
  /**
   * ALT landmarks of the graph, which the workers get with the roads. Resolved
   * once here: this is the only place `PATHFINDING_LANDMARKS` (via the zod
   * schema) is read.
   */
  private landmarkCount: number;
  private freeFlowFactors: Record<HighwayType, number>;
  /**
   * The side traffic keeps to: for turn costs, lanes and the traffic colours alike.
   * Only {@link swapGraphWith} changes it, with the map.
   */
  public readonly driveSide: DriveSide;
  private speedProfileRatio: number | null;
  private pathfindingKernel: PathfindingKernel;
  /** Last applied learned-speed table, replayed to the pool when it starts. */
  private speedOverrides: SpeedOverrideTable | null = null;
  /**
   * Last set global weather speed factor (fleetsim-all-1ajn.5), replayed to the
   * pool when it lazily starts — same reason `speedOverrides` is: weather may
   * already be non-default by the time the first async route request creates
   * the pool.
   */
  private weatherFactor = 1;
  private readonly lockstepRouting: boolean;
  private readonly createWorker?: PathfindingWorkerFactory;
  /** Incidents as of {@link incidentSnapshotOf}, never mutated once handed out. */
  private incidentSnapshot: RouteIncidents | undefined;
  private incidentSnapshotOf: { engine: PathfindingEngine; version: number } | null = null;
  /** By edge number: the incident version that last changed the speed factor there. */
  private incidentChangesOf: { engine: PathfindingEngine; changedAt: Uint32Array } | null = null;
  /** What the closed roads cut off, as of an incident version. */
  private pocketsOf: { version: number; pockets: ClosurePockets } | null = null;
  /** Called before every route request so a profile can follow the sim clock. */
  private routeRequestHook: (() => void) | null = null;

  /**
   * Builds the graph from `geojsonPath` synchronously. `prebuilt` (used by
   * {@link RoadNetwork.loadOffThread}) supplies a graph and spatial index that
   * were already built from that file with these options.
   */
  constructor(
    geojsonPath: string,
    options?: RoadNetworkOptions,
    prebuilt?: { built: BuiltNetwork; spatial: SpatialIndex }
  ) {
    super();
    this.geojsonPath = geojsonPath;
    const settings = resolveGraphSettings(options);
    this.landmarkCount = settings.landmarkCount;
    this.freeFlowFactors = settings.freeFlowFactors;
    this.speedProfileRatio = settings.speedProfileRatio;
    this.pathfindingKernel = settings.pathfindingKernel;
    this.lockstepRouting = options?.lockstepRouting ?? false;
    this.createWorker = options?.createWorker;

    // Parse the raw GeoJSON into a local — NOT a field — so the only reference
    // is dropped when the constructor returns and the blob can be GC'd.
    const built =
      prebuilt?.built ??
      new GraphBuilder({
        landmarkCount: this.landmarkCount,
        freeFlowFactors: this.freeFlowFactors,
        speedProfileRatio: this.speedProfileRatio,
      }).build(JSON.parse(fs.readFileSync(geojsonPath, "utf8")) as FeatureCollection);
    // The raw collection is unreferenced from here on; it is released for GC.

    this.nodes = built.nodes;
    this.driveSide = settings.driveSide ?? driveSideOf(this.nodes);
    this.edges = built.edges;
    this.roads = built.roads;
    this.pois = built.pois;
    this.speedLimits = built.speedLimits;
    this.lineStringFeatures = built.lineStringFeatures;

    this.spatial = prebuilt?.spatial ?? new SpatialIndex(this.nodes, this.edges, this.pois);
    this.pathfinding = new PathfindingEngine(
      {
        nodes: this.nodes,
        edges: this.edges,
        edgeBaseCost: built.edgeBaseCost,
        connectedEdges: built.connectedEdges,
        turnBans: built.turnBans,
        driveSide: this.driveSide,
        maxNetworkSpeed: built.maxNetworkSpeed,
        landmarks: built.landmarks,
        speedProfileRatio: this.speedProfileRatio,
      },
      options
    );
  }

  /**
   * Builds a network like the constructor does, without holding the event
   * loop: reading, parsing and building the graph (the seconds-long part) run
   * in a worker thread, and the objects are rebuilt and indexed here in short
   * time slices. The result is identical to `new RoadNetwork(geojsonPath,
   * options)`. Rejects when the file is missing or malformed, the graph build
   * throws, or the worker dies.
   */
  public static async loadOffThread(
    geojsonPath: string,
    options?: RoadNetworkOptions,
    buildOptions?: BuildOffThreadOptions
  ): Promise<RoadNetwork> {
    const { landmarkCount, freeFlowFactors, speedProfileRatio } = resolveGraphSettings(options);
    const built = await buildGraphOffThread(
      { geojsonPath, landmarkCount, freeFlowFactors, speedProfileRatio },
      buildOptions
    );
    const spatial = await SpatialIndex.buildSliced(built.nodes, built.edges, built.pois);
    const network = new RoadNetwork(geojsonPath, options, { built, spatial });
    await network.pathfinding.indexSliced();
    return network;
  }

  // ─── Bounding box / random sampling (SpatialIndex) ──────────────────

  public getBoundingBox(): BoundingBox {
    return this.spatial.getBoundingBox();
  }

  /** The samplers draw from `rng`, or from the ambient source without one. */
  public getRandomEdge(rng?: Rng): Edge {
    return this.spatial.getRandomEdge(rng);
  }

  public getRandomNode(rng?: Rng): Node {
    return this.spatial.getRandomNode(rng);
  }

  public getRandomPOINode(rng?: Rng): Node | null {
    return this.spatial.getRandomPOINode(rng);
  }

  public getPOINodes(): Node[] {
    return this.spatial.getPOINodes();
  }

  public findNearestNode(position: [number, number]): Node {
    return this.spatial.findNearestNode(position);
  }

  /** The road segment closest to `position`, or null when none is within `maxKm`. */
  public findNearestEdge(position: [number, number], maxKm: number): NearestEdge | null {
    return this.spatial.findNearestEdge(position, maxKm);
  }

  /** The same stretch of road driven the other way, unless it is one-way. */
  public getOppositeEdge(edge: Edge): Edge | undefined {
    return edge.end.connections.find((back) => back.end === edge.start);
  }

  /**
   * The node a job or dispatch stop at `position` is served from: the nearest
   * one, or the nearest in the main part of the map when that one is cut off
   * from it. Null when that takes it more than {@link MAX_STOP_SNAP_KM} further,
   * so no vehicle could be sent there.
   */
  public findStopNode(position: [number, number]): Node | null {
    const nearest = this.findNearestNode(position);
    if (this.isInMainPart(nearest)) return nearest;
    return this.spatial.findMainNodeNear(nearest, position, MAX_STOP_SNAP_KM);
  }

  // ─── Roads / search (graph) ─────────────────────────────────────────

  public getAllRoads(): Road[] {
    const seen = new Set<Road>();
    const roads: Road[] = [];
    for (const road of this.roads.values()) {
      if (!seen.has(road)) {
        seen.add(road);
        roads.push(road);
      }
    }
    return roads;
  }

  /**
   * Finds the nearest road to a given geographic position.
   * First finds the nearest node, then returns the road containing that node.
   *
   * @throws {Error} If no road contains the nearest node
   */
  public findNearestRoad(position: [number, number]): Road {
    const node = this.findNearestNode(position);
    for (const road of this.roads.values()) {
      if (road.nodeIds.has(node.id)) {
        return road;
      }
    }
    throw new Error("Could not find road by node");
  }

  public searchByName(query: string): Array<{
    name: string;
    nameEn: string;
    nodeIds: string[];
    coordinates: [number, number][];
  }> {
    const lowerQuery = query.toLowerCase();
    const seen = new Set<string>();
    const results: Array<{
      name: string;
      nameEn: string;
      nodeIds: string[];
      coordinates: [number, number][];
    }> = [];

    for (const [, road] of this.roads) {
      // Deduplicate — same Road object may be indexed under both name and name:en
      const roadKey = road.name || road.nameEn;
      if (seen.has(roadKey)) continue;

      if (
        road.name.toLowerCase().includes(lowerQuery) ||
        road.nameEn.toLowerCase().includes(lowerQuery)
      ) {
        seen.add(roadKey);
        results.push({
          name: road.name,
          nameEn: road.nameEn,
          nodeIds: Array.from(road.nodeIds),
          coordinates: road.streets.flat(),
        });
      }
    }

    return results;
  }

  // ─── Data-backed collections (derived eagerly, raw blob released) ───

  public getAllPOIs(): Array<POI> {
    return this.pois;
  }

  public getSpeedLimits(): Array<SpeedLimitSign> {
    return this.speedLimits;
  }

  public getFeatures(): FeatureCollection {
    return this.lineStringFeatures;
  }

  // ─── Pathfinding (PathfindingEngine + PathfindingPool) ──────────────

  public getConnectedEdges(edge: Edge): Edge[] {
    return this.pathfinding.getConnectedEdges(edge);
  }

  public getFallbackEdge(edge: Edge): Edge {
    return this.pathfinding.getFallbackEdge(edge);
  }

  /**
   * Whether `node` is in the main part of the map, where every node can be
   * reached from every other. A vehicle elsewhere may have no route to anywhere.
   */
  public isInMainPart(node: Node): boolean {
    return this.spatial.isInMainPart(node);
  }

  /** Roads out of `node`, without those a vehicle could not come back from. */
  public getRoadsToStartOn(node: Node): Edge[] {
    return this.spatial.preferMainPart(node.connections);
  }

  /**
   * Roads a vehicle with no route may take at the end of `edge`: like
   * {@link getConnectedEdges}, but it stays in (or enters) the main part of the
   * map while any road allows it, turning round if that is the only way.
   */
  public getWanderEdges(edge: Edge): Edge[] {
    const connected = this.spatial.preferMainPart(this.getConnectedEdges(edge));
    if (connected.length === 0 || this.isInMainPart(connected[0].end)) return connected;
    return this.isInMainPart(edge.end) ? this.getRoadsToStartOn(edge.end) : connected;
  }

  /**
   * Finds the shortest route between two nodes using A* pathfinding.
   * Returns null if no route exists between the nodes.
   *
   * @param arrival  Edge a moving vehicle reaches `start` on; its turn bans,
   *   U-turn rule and turn cost then apply to the first turn (see
   *   `PathfindingEngine.findRoute`).
   */
  public findRoute(start: Node, end: Node, arrival?: Edge | null): Route | null {
    this.routeRequestHook?.();
    return this.pathfinding.findRoute(start, end, arrival);
  }

  /**
   * OSM turn restrictions resolved to edge level: arriving edge id -> ids of
   * the edges that may not follow it. Returns a shallow copy of the map.
   */
  public getTurnBans(): Map<string, Set<string>> {
    return new Map(this.pathfinding.bans);
  }

  /**
   * Turn cost (hours) for driving from `from` onto the consecutive edge `to`,
   * exactly as the route search charges it. Used to price route ETAs.
   */
  public turnCostHours(from: Edge, to: Edge): number {
    return this.pathfinding.turnCostHours(from, to);
  }

  // ─── Learned speed profiles (fleetsim-all-1ajn.4) ───────────────────

  /** Number of graph edges; the range of {@link edgeIndexOf}. */
  public get edgeCount(): number {
    return this.pathfinding.edgeCount;
  }

  /** Dense index of a graph edge (shared with the pool workers), or -1. */
  public edgeIndexOf(edge: Edge): number {
    return this.pathfinding.edgeIndexOf(edge);
  }

  public edgeAt(index: number): Edge | undefined {
    return this.pathfinding.edgeAt(index);
  }

  /** Whether learned speed profiles are enabled for this graph. */
  public get speedProfilesEnabled(): boolean {
    return this.speedProfileRatio !== null;
  }

  /**
   * Replaces the learned-speed table on the main thread and in every pool
   * worker. Messages to a worker are delivered in order, so every route request
   * posted after this call is searched with the new table; the version bump
   * keys the route cache so no route priced under an older table is served.
   * Returns false when speed profiles are disabled.
   */
  public setSpeedOverrides(table: SpeedOverrideTable): boolean {
    if (!this.pathfinding.setSpeedOverrides(table)) return false;
    this.speedOverrides = table;
    this.pathfindingPool?.setSpeedOverrides(table);
    return true;
  }

  /** The (clamped) learned speed routing currently uses for `edge`, if any. */
  public learnedSpeedKmh(edge: Edge): number | undefined {
    return this.pathfinding.learnedSpeedKmh(edge);
  }

  public get speedProfileVersion(): number {
    return this.pathfinding.speedProfileVersion;
  }

  /** Installs (or clears) the hook run at the start of every route request. */
  public setRouteRequestHook(hook: (() => void) | null): void {
    this.routeRequestHook = hook;
  }

  /** Puts the route cache's expiry on the simulation's clock. */
  public setTimeSource(now: () => number): void {
    this.pathfinding.setTimeSource(now);
  }

  /** Clear all cached routes. */
  public clearRouteCache(): void {
    this.pathfinding.clearRouteCache();
  }

  /** Replace incident edge speed factors. Cache invalidation is handled by the fingerprint key. */
  public setIncidentEdges(edgeSpeedFactors: Map<string, number>): void {
    const before = this.pathfinding.incidents;
    this.pathfinding.setIncidentEdges(edgeSpeedFactors);
    this.noteIncidentChanges(before);
  }

  /** Clear all incident edge data. Cache invalidation is handled by the fingerprint key. */
  public clearIncidentEdges(): void {
    const before = this.pathfinding.incidents;
    this.pathfinding.clearIncidentEdges();
    this.noteIncidentChanges(before);
  }

  private noteIncidentChanges(before: ReadonlyMap<string, number>): void {
    const { incidents, incidentVersion } = this.pathfinding;
    const changedAt = this.incidentChanges();
    const note = (id: string) => {
      for (const edge of this.edgesNamed(id)) changedAt[this.edgeIndexOf(edge)] = incidentVersion;
    };
    for (const [id, factor] of incidents) if (before.get(id) !== factor) note(id);
    for (const id of before.keys()) if (!incidents.has(id)) note(id);
  }

  private incidentChanges(): Uint32Array {
    const engine = this.pathfinding;
    if (this.incidentChangesOf?.engine !== engine) {
      this.incidentChangesOf = { engine, changedAt: new Uint32Array(engine.edgeCount) };
    }
    return this.incidentChangesOf.changedAt;
  }

  /**
   * Whether incidents have changed how fast this edge is since {@link incidentVersion}
   * was `version`. An incident touches a handful of roads, so most of what was
   * worked out from the old set still holds.
   */
  public incidentsChangedOn(edge: Edge, version: number): boolean {
    const index = this.edgeIndexOf(edge);
    // An edge that is not part of the graph has no record.
    return index < 0 || this.incidentChanges()[index] > version;
  }

  /** The edges with this id: parallel roads between the same two nodes share one. */
  private edgesNamed(id: string): Edge[] {
    return this.edges.get(id)?.start.connections.filter((edge) => edge.id === id) ?? [];
  }

  /** Bumped whenever {@link setIncidentEdges} or {@link clearIncidentEdges} runs. */
  public get incidentVersion(): number {
    return this.pathfinding.incidentVersion;
  }

  /**
   * How much an incident slows a vehicle driving on this edge, in (0, 1]; 1 when
   * there is none. A closure leaves a crawl; see {@link CLOSURE_CRAWL_FACTOR}.
   */
  public incidentSpeedFactor(edgeId: string): number {
    const { incidents } = this.pathfinding;
    if (incidents.size === 0) return 1;
    const factor = incidents.get(edgeId);
    return factor === undefined ? 1 : Math.max(factor, CLOSURE_CRAWL_FACTOR);
  }

  /** Whether an incident closes this edge: only a vehicle already on it may drive there. */
  public isClosed(edgeId: string): boolean {
    return this.pathfinding.incidents.get(edgeId) === 0;
  }

  /**
   * Whether a vehicle at `node` cannot get away while the roads are closed that
   * are now, see {@link findClosurePockets}.
   */
  public hasNoWayOut(node: Node): boolean {
    return this.pockets().noWayOut.has(node);
  }

  /** Whether the closed roads cut `node` off: it cannot be reached, or not be left again. */
  public isCutOffByClosure(node: Node): boolean {
    const { noWayOut, noWayIn } = this.pockets();
    return noWayOut.has(node) || noWayIn.has(node);
  }

  private pockets(): ClosurePockets {
    const { incidents, incidentVersion } = this.pathfinding;
    if (incidents.size === 0) return NO_POCKETS;
    if (this.pocketsOf?.version !== incidentVersion) {
      const closed = new Map<string, Edge>();
      for (const [id, factor] of incidents) {
        const edge = factor === 0 ? this.edges.get(id) : undefined;
        if (edge) closed.set(id, edge);
      }
      const pockets = findClosurePockets(closed, {
        nodeCount: this.nodes.size,
        roadsInto: (node) => this.pathfinding.getRoadsInto(node),
      });
      this.pocketsOf = { version: incidentVersion, pockets };
    }
    return this.pocketsOf.pockets;
  }

  /** Speed multiplier of every edge with an incident; 0 is a closure. */
  public incidentSpeedFactors(): ReadonlyMap<string, number> {
    return this.pathfinding.incidents;
  }

  private incidentsForRequest(): RouteIncidents | undefined {
    const engine = this.pathfinding;
    const of = this.incidentSnapshotOf;
    if (of?.engine !== engine || of.version !== engine.incidentVersion) {
      this.incidentSnapshotOf = { engine, version: engine.incidentVersion };
      this.incidentSnapshot = engine.incidents.size > 0 ? this.numberIncidents() : undefined;
    }
    return this.incidentSnapshot;
  }

  private numberIncidents(): RouteIncidents {
    const edges: number[] = [];
    const factors: number[] = [];
    for (const [id, factor] of this.pathfinding.incidents) {
      for (const edge of this.edgesNamed(id)) {
        edges.push(this.pathfinding.edgeIndexOf(edge));
        factors.push(factor);
      }
    }
    return { edges: Int32Array.from(edges), factors: Float64Array.from(factors) };
  }

  /**
   * Sets the global weather speed factor (clamped to `(0, 1]`) on the
   * main-thread engine and every pool worker, and remembers it so a
   * lazily-created pool starts in sync. Read by routing cost
   * ({@link findRoute}/{@link findRouteAsync}), {@link RouteManager.estimateTo}
   * and {@link RouteManager.updateSpeed} via {@link getWeatherFactor}, so ETAs
   * and simulated movement stay consistent with each other.
   */
  public setWeatherFactor(factor: number): void {
    this.pathfinding.setWeatherFactor(factor);
    this.weatherFactor = this.pathfinding.getWeatherFactor();
    this.pathfindingPool?.setWeatherFactor(this.weatherFactor);
  }

  /** Current global weather speed factor (1 = no effect / disabled). */
  public getWeatherFactor(): number {
    return this.pathfinding.getWeatherFactor();
  }

  /** Return hit/miss statistics for the route cache. */
  public routeCacheStats(): CacheStats {
    return this.pathfinding.routeCacheStats();
  }

  /**
   * Nodes expanded by the most recent synchronous `findRoute` call. This is the
   * quantity the ALT landmark heuristic exists to shrink, so it is exposed for
   * benchmarks and regression tests.
   */
  public get lastExpandedNodes(): number {
    return this.pathfinding.expandedNodes;
  }

  /** Looks up an edge by its ID. */
  public getEdge(id: string): Edge | undefined {
    return this.edges.get(id);
  }

  /** Every edge whose end carries a signal, stop or give-way sign facing it. */
  public getControlledEdges(): Edge[] {
    const controlled: Edge[] = [];
    for (const edge of this.edges.values()) if (edge.control) controlled.push(edge);
    return controlled;
  }

  /** Edges ending in each of `nodes`. One scan of the graph, so ask for all at once. */
  public getIncomingEdges(nodes: ReadonlySet<Node>): Map<Node, Edge[]> {
    const incoming = new Map<Node, Edge[]>();
    if (nodes.size === 0) return incoming;
    for (const edge of this.edges.values()) {
      if (!nodes.has(edge.end)) continue;
      const list = incoming.get(edge.end);
      if (list) list.push(edge);
      else incoming.set(edge.end, [edge]);
    }
    return incoming;
  }

  /**
   * Async pathfinding that delegates A* to a worker-thread pool.
   * The cache check and route reconstruction happen on the main thread;
   * only the graph traversal runs off-thread.
   *
   * Requests queue by `request.priority` and can be withdrawn through
   * `request.signal`. Rejects when they are, or when the workers fail.
   */
  public async findRouteAsync(
    start: Node,
    end: Node,
    restrictedHighways?: string[],
    arrival?: Edge | null,
    request?: RouteRequestOptions
  ): Promise<Route | null> {
    this.routeRequestHook?.();
    // Held for the whole search: a map switch meanwhile must not have this
    // route rebuilt from, or cached in, the other graph.
    const engine = this.pathfinding;
    const from = engine.validArrival(start, arrival);
    // Check cache first — keyed identically to the sync path, plus the
    // restricted-highway profile (a different profile yields a different route)
    // and the arrival edge (it changes which first turns are legal / cost).
    const highwayKey = restrictedHighways?.length ? restrictedHighways.join(",") : "";
    const cacheKey = `${start.id}|${end.id}|${engine.costFingerprint()}|${highwayKey}${PathfindingEngine.arrivalKey(from)}`;
    const cached = engine.getCachedRoute(cacheKey);
    if (cached) return cached;

    // Not on this map (any more): there is no route.
    const [startIndex, endIndex] = [engine.nodeIndexOf(start), engine.nodeIndexOf(end)];
    if (startIndex < 0 || endIndex < 0) return null;

    const result = await this.ensurePool().findRoute(
      startIndex,
      endIndex,
      this.incidentsForRequest(),
      restrictedHighways,
      from ? engine.edgeIndexOf(from) : undefined,
      request
    );
    if (!result) return null;

    const edges = result.edges.map((index) => engine.edgeAt(index) as Edge);
    const route = { edges, distance: result.distance };
    engine.setCachedRoute(cacheKey, route);
    return { edges: [...route.edges], distance: route.distance };
  }

  /** The worker pool, started on first use. Throws when no worker can run. */
  private ensurePool(): PathfindingPool {
    if (!this.pathfindingPool) {
      this.pathfindingPool = new PathfindingPool(this.pathfinding.getRoadTables(), {
        poolSize: config.pathfindingWorkers,
        speedProfileRatio: this.speedProfileRatio,
        kernel: this.pathfindingKernel,
        holdResults: this.lockstepRouting,
        createWorker: this.createWorker,
      });
      if (this.speedOverrides) this.pathfindingPool.setSpeedOverrides(this.speedOverrides);
      if (this.weatherFactor !== 1) this.pathfindingPool.setWeatherFactor(this.weatherFactor);
    }
    return this.pathfindingPool;
  }

  /**
   * Why no route can be planned, or null while routing works. Before the first
   * request there are no workers to ask, only whether they can be started.
   */
  public get routingError(): Error | null {
    if (this.pathfindingPool) return this.pathfindingPool.unavailable;
    return this.createWorker ? null : missingWorkerBundle();
  }

  /**
   * Starts the workers now and throws if routing cannot work at all. A headless
   * run calls it first, so a missing worker bundle ends the run with a message
   * instead of leaving a fleet that never gets a route.
   */
  public assertRoutingAvailable(): void {
    const { unavailable } = this.ensurePool();
    if (unavailable) throw unavailable;
  }

  /**
   * Runs all outstanding route searches to completion, including the ones their
   * results lead to (the next leg of a trip, a second try), delivering them in
   * request order. When it resolves, every route asked for before the call has
   * been applied. No time limit: slow workers make a run slower, never different.
   */
  public async settleRouting(): Promise<void> {
    for (;;) {
      // One turn of the event loop runs every promise callback already due, so
      // requests made from them are in the pool before it is looked at.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const pool = this.pathfindingPool;
      if (!pool || pool.pendingCount === 0) return;
      await pool.settle();
      if (pool.unavailable) throw pool.unavailable;
    }
  }

  /**
   * Waits (bounded) for in-flight pathfinding-pool requests to settle.
   * Returns true if the pool drained (or was never started) within the timeout.
   */
  public async drainPathfinding(timeoutMs: number): Promise<boolean> {
    if (!this.pathfindingPool) return true;
    return this.pathfindingPool.drain(timeoutMs);
  }

  /**
   * Shuts down the worker-thread pool, if running.
   * Call during graceful shutdown to avoid dangling threads.
   */
  public async shutdownWorkers(): Promise<void> {
    if (this.pathfindingPool) {
      await this.pathfindingPool.shutdown();
      this.pathfindingPool = null;
    }
  }

  // ─── Map hot swap (map library) ─────────────────────────────────────

  /** Number of graph nodes. */
  public get nodeCount(): number {
    return this.nodes.size;
  }

  /** Whether the map says how high its roads are. */
  public get hasHeights(): boolean {
    for (const node of this.nodes.values()) {
      if (node.altitude !== undefined) return true;
    }
    return false;
  }

  /** The GeoJSON file this graph was built from. */
  public get sourcePath(): string {
    return this.geojsonPath;
  }

  /**
   * Exchanges everything built from the GeoJSON with `other`: graph, spatial
   * index, route engine (and so its route cache and incident edges), derived
   * collections, driving side, heat zones and the worker pool. This instance keeps its
   * identity, event listeners, route-request hook and weather factor, so every
   * module holding a reference to it now runs on the other graph without
   * being rewired. Calling it again with the same `other` swaps back, which is
   * how a failed map switch rolls back.
   *
   * Afterwards `other` owns the previous graph and pool; the caller shuts its
   * workers down once the swap is committed. Emits `heatzones` with the
   * incoming graph's zones (none for a freshly built one).
   */
  public swapGraphWith(other: RoadNetwork): void {
    const fields = [
      "nodes",
      "edges",
      "roads",
      "spatial",
      "pathfinding",
      "pois",
      "speedLimits",
      "lineStringFeatures",
      "heatZoneManager",
      "pathfindingPool",
      "geojsonPath",
      "speedOverrides",
      "driveSide",
    ] as const;
    const self = this as unknown as Record<string, unknown>;
    const that = other as unknown as Record<string, unknown>;
    for (const field of fields) {
      const value = self[field];
      self[field] = that[field];
      that[field] = value;
    }
    // The clock and the weather are properties of the world, not the map: carry
    // them onto the incoming graph (and its pool, when one is already running).
    this.heatZoneManager.setTimeSource(this.heatZoneClock);
    this.pathfinding.setWeatherFactor(this.weatherFactor);
    this.pathfindingPool?.setWeatherFactor(this.weatherFactor);
    this.emit("heatzones", this.exportHeatZones());
  }

  // ─── Heat zones (HeatZoneManager) ───────────────────────────────────

  /** What new heat zones are stamped with, on this map and the ones after it. */
  public setHeatZoneClock(now: () => number): void {
    this.heatZoneClock = now;
    this.heatZoneManager.setTimeSource(now);
  }

  public generateHeatedZones(
    options: {
      count?: number;
      minRadius?: number;
      maxRadius?: number;
      minIntensity?: number;
      maxIntensity?: number;
    } = {}
  ): void {
    const edges = Array.from(this.edges.values());
    const nodes = Array.from(this.nodes.values());
    this.heatZoneManager.generateHeatedZones(edges, nodes, options);
    this.emit("heatzones", this.exportHeatZones());
  }

  public exportHeatZones(): HeatZoneFeature[] {
    return this.heatZoneManager.exportHeatedZonesAsFeatures();
  }

  public isPositionInHeatZone(position: [number, number]): boolean {
    return this.heatZoneManager.isPositionInHeatZone(position);
  }

  /** Intensity of the hottest zone at this position, or null when in none. */
  public getHeatZoneIntensityAt(position: [number, number]): number | null {
    return this.heatZoneManager.getIntensityAt(position);
  }

  /**
   * Appends `count` randomly-generated heat zones to the existing set and
   * broadcasts the full list. Used by the on-demand "seed" endpoint. Zones keep
   * to the scale of the map.
   */
  public seedHeatZones(count: number = HEAT_ZONE_DEFAULTS.COUNT): HeatZoneFeature[] {
    const { minLat, maxLat, minLon, maxLon } = this.getBoundingBox();
    const shorterSide = Math.min(
      calculateDistance([minLat, minLon], [maxLat, minLon]),
      calculateDistance([minLat, minLon], [minLat, maxLon])
    );
    const scale = Math.min(
      1,
      (shorterSide * HEAT_ZONE_DEFAULTS.MAX_RADIUS_SHARE) / HEAT_ZONE_DEFAULTS.MAX_RADIUS
    );
    // generateHeatedZones emits "heatzones" itself, so no extra emit here.
    this.generateHeatedZones({
      count,
      minRadius: HEAT_ZONE_DEFAULTS.MIN_RADIUS * scale,
      maxRadius: HEAT_ZONE_DEFAULTS.MAX_RADIUS * scale,
      minIntensity: HEAT_ZONE_DEFAULTS.MIN_INTENSITY,
      maxIntensity: HEAT_ZONE_DEFAULTS.MAX_INTENSITY,
    });
    return this.exportHeatZones();
  }

  /**
   * Adds a single manually-drawn heat zone and broadcasts the full list.
   */
  public addHeatZone(input: {
    polygon: number[][];
    intensity: number;
    id?: string;
  }): HeatZoneFeature {
    const feature = this.heatZoneManager.addZone(input);
    this.emit("heatzones", this.exportHeatZones());
    return feature;
  }

  /**
   * Updates a heat zone's geometry and/or intensity, broadcasting the full list
   * on success. Returns the updated feature, or null if the id is unknown.
   */
  public updateHeatZone(
    id: string,
    patch: { polygon?: number[][]; intensity?: number }
  ): HeatZoneFeature | null {
    const feature = this.heatZoneManager.updateZone(id, patch);
    if (feature) this.emit("heatzones", this.exportHeatZones());
    return feature;
  }

  /**
   * Removes a heat zone by id, broadcasting the full list on success. Returns
   * whether the zone existed.
   */
  public removeHeatZone(id: string): boolean {
    const existed = this.heatZoneManager.removeZone(id);
    if (existed) this.emit("heatzones", this.exportHeatZones());
    return existed;
  }

  /**
   * Rescales generated heat zones for the given simulated hour (see
   * `HeatZoneManager.applyTimeOfDay`) and broadcasts the full list only when an
   * intensity actually moved. Manually-drawn zones are untouched.
   *
   * @returns whether anything changed (and therefore whether "heatzones" was emitted).
   */
  public applyHeatZoneTimeOfDay(hour: number, profile?: TrafficProfile): boolean {
    const changed = this.heatZoneManager.applyTimeOfDay(hour, profile);
    if (changed) this.emit("heatzones", this.exportHeatZones());
    return changed;
  }

  /**
   * Removes every heat zone and broadcasts the now-empty list.
   */
  public clearHeatZones(): void {
    this.heatZoneManager.clearZones();
    this.emit("heatzones", this.exportHeatZones());
  }
}
