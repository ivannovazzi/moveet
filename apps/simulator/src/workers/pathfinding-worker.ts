/**
 * Worker thread for pathfinding on the road network.
 *
 * Receives its bootstrap settings via `workerData` (see
 * {@link PathfindingWorkerData}), parses the network into an adjacency graph,
 * packs that into flat arrays and processes route requests from the main thread
 * with the search `PATHFINDING_KERNEL` names: a contraction hierarchy or A*, in
 * Blood (WebAssembly) or TypeScript (see `../modules/pathfinding/routeKernel`).
 *
 * Protocol:
 *   Request:  { type: 'findRoute', id: number, startId: string, endId: string, incidentEdges?: Record<string, number>, restrictedHighways?: string[], arrival?: { edgeId: string, startId: string } }
 *   Response: { type: 'result',    id: number, route: { edgeIds: string[], distance: number } | null }
 *   Table:    { type: 'speedProfile', indices: Int32Array, speeds: Float32Array }  (no response;
 *             replaces the learned-speed table used by every later request, see applySpeedOverrides)
 *   Weather:  { type: 'weather', factor: number }  (no response; replaces the global weather speed
 *             factor used by every later request, see applyWeatherFactor — fleetsim-all-1ajn.5)
 *   Fallback: { type: 'kernelFallback', reason: string }  (sent once, when a Blood kernel was
 *             asked for and could not be used; routes keep coming from its TypeScript twin)
 *
 * This worker no longer hand-duplicates the A* cost function, the binary heap or
 * the OSM-tag parsers: it imports them from the same canonical modules the
 * main-thread RoadNetwork uses (`../modules/pathfinding/{cost,heap}` and
 * `../modules/roadnetwork/types`). Those imports use extensionless ESM specifiers
 * that plain Node cannot resolve when this file is launched directly via
 * `new Worker(...)`, so the worker is pre-bundled into a self-contained
 * `dist/workers/pathfinding-worker.cjs` at build time (esbuild) and the
 * PathfindingPool launches that bundle. Under vitest the equivalence test imports
 * this module in-process (vitest transforms the TS + its relative imports), so
 * the same shared code is exercised both ways. The turn model (penalties, OSM
 * restriction parsing and resolution to edge bans) is shared the same way via
 * `../modules/pathfinding/turns`. The only logic still local to the worker is the
 * GeoJSON-to-adjacency parse: it builds a flat, non-circular node/edge shape that
 * differs from GraphBuilder's circular `Edge` objects, so sharing it is not worth
 * the entanglement (see the deferred note in apps/simulator/CLAUDE.md).
 *
 * The A* heuristic is ALT (landmarks + triangle inequality) with the
 * straight-line bound as a floor; the preprocessing itself is shared with the main
 * thread via `../modules/pathfinding/landmarks`. The landmark COUNT arrives in
 * `workerData` (parsed from `PATHFINDING_LANDMARKS` by the zod schema on the
 * main thread — the bundle must not import that module), but the tables
 * themselves are recomputed here from the same GeoJSON. Selection is
 * deterministic, so all copies are identical — but they are also duplicated per
 * worker (see the memory note in apps/simulator/CLAUDE.md). The contraction
 * hierarchy has no use for landmarks, so with it none are computed here.
 */

import { parentPort, workerData } from "worker_threads";
import fs from "fs";
import path from "path";
import type { FeatureCollection, LineString } from "geojson";
import {
  computeBaseTravelTime,
  applyDynamicCost,
  clampWeatherFactor,
  landmarkLowerBoundCost,
  mergeNodeControl,
  nodeDelayHours,
  TRAFFIC_CALMING_MAX_SPEED_KMH,
  type NodeControl,
} from "../modules/pathfinding/cost";
import {
  DEFAULT_PATHFINDING_KERNEL,
  type PathfindingKernel,
  type RouteArrival as WorkerArrival,
  RouteKernel,
  usesHierarchy,
} from "../modules/pathfinding/routeKernel";
import { SnapGrid } from "../modules/pathfinding/snapGrid";
import {
  DEFAULT_DRIVE_SIDE,
  bearingDegrees,
  parseTurnRestriction,
  resolveTurnBans,
  type DriveSide,
  type TurnGraphEdge,
  type TurnRestriction,
} from "../modules/pathfinding/turns";
import {
  AltHeuristic,
  type LandmarkIndex,
  DEFAULT_LANDMARK_COUNT,
  buildCsrPair,
  buildLandmarkIndex,
  sortedNodeIds,
} from "../modules/pathfinding/landmarks";
import {
  parseSmoothness,
  resolveMaxSpeed,
  parseOneway,
  parseNodeControls,
  MAX_CONTROL_SNAP_KM,
  DEFAULT_FREE_FLOW_FACTORS,
  VALID_HIGHWAYS,
} from "../modules/roadnetwork/types";
import type { HighwayType } from "../types";

// ---------------------------------------------------------------------------
// Bootstrap contract
// ---------------------------------------------------------------------------

/**
 * Everything `PathfindingPool` hands a worker at spawn time.
 *
 * This is the ONLY channel by which configuration reaches a worker: the bundle
 * must stay free of the zod/dotenv/pino config module (see the header above and
 * `scripts/build-worker.mjs`), so `PathfindingPool` resolves settings on the
 * main thread and passes the resolved values here. `PathfindingPool` imports
 * this interface as a type, which erases at build time and cannot pull the pool
 * (and its logger) into the worker bundle.
 */
export interface PathfindingWorkerData {
  /** Path to the GeoJSON road network the worker builds its graph from. */
  geojsonPath: string;
  /**
   * ALT landmarks to precompute, already parsed and clamped from
   * `PATHFINDING_LANDMARKS` by the zod schema in `utils/config.ts`. `0`
   * disables preprocessing and restores the pure-haversine heuristic.
   */
  landmarkCount?: number;
  /** Per-highway-class free-flow factors, already parsed from `FREE_FLOW_FACTORS`. */
  freeFlowFactors?: Record<HighwayType, number>;
  /** Drive side for turn penalties, already parsed from `DRIVE_SIDE`. */
  driveSide?: DriveSide;
  /**
   * `SPEED_PROFILE_MAX_SPEED_RATIO` when learned speed profiles are enabled,
   * null/absent when disabled. Shapes the landmark tables exactly as on the main
   * thread; the tables themselves arrive later as `speedProfile` messages.
   */
  speedProfileRatio?: number | null;
  /** `PATHFINDING_KERNEL`: which search to run. */
  kernel?: PathfindingKernel;
}

/** A learned-speed table: clamped-on-arrival speeds (km/h) by dense edge index. */
interface SpeedTable {
  indices: ArrayLike<number>;
  speeds: ArrayLike<number>;
}

// ---------------------------------------------------------------------------
// Lightweight graph types (no circular refs)
// ---------------------------------------------------------------------------

interface WorkerEdge {
  id: string;
  streetId: string;
  startNodeId: string;
  endNodeId: string;
  endNode: WorkerNode;
  /** Dense search index (insertion order, as on the main thread). */
  index: number;
  distance: number;
  /** Bearing in degrees, computed exactly as GraphBuilder does (reverse = forward + 180). */
  bearing: number;
  /** Mirrors `Edge.oneway`: the way carries no oncoming traffic. */
  oneway: boolean;
  maxSpeed: number;
  freeFlowSpeed: number;
  surface: string;
  highway: string;
  lanes: number;
  capacity: number;
  smoothnessFactor: number;
  /** Precomputed static travel time (hours); learned speeds are applied on the packed graph. */
  baseTravelTime: number;
  /** Precomputed node-control delay (hours) for arriving via this edge; 0 when none. */
  nodeDelayH: number;
}

interface WorkerNode {
  id: string;
  lat: number;
  lon: number;
  edges: WorkerEdge[];
  trafficSignal?: boolean;
  /** Distinct neighbouring nodes (in or out); mirrors `Node.degree`. */
  degree: number;
  /** Dense search index (insertion order). */
  index: number;
  /**
   * Index into the ALT landmark distance tables, assigned in sorted-node-id
   * order so it matches the main thread's assignment for the same GeoJSON.
   * -1 when landmark preprocessing is disabled.
   */
  altIndex: number;
}

// ---------------------------------------------------------------------------
// Graph building
// ---------------------------------------------------------------------------

/**
 * Landmark tables of the last graph built, kept for {@link landmarkHeuristic}
 * only: the kernels carry their own packed copy.
 *
 * The worker computes its OWN landmark tables rather than receiving them from
 * the main thread. Selection is deterministic (sorted node ids + lowest-index
 * tie-breaks), so every worker and the main thread independently pick the same
 * landmarks and therefore run the identical search.
 */
let _landmarks: LandmarkIndex | null = null;
/** Nodes expanded by the most recent `findRoute` call (non-stale heap pops). */
let _lastExpandedNodes = 0;
/**
 * Global weather speed factor (fleetsim-all-1ajn.5) for in-process graphs,
 * `(0, 1]`, 1 = no effect (mirrors `PathfindingEngine.weatherFactor`). It
 * persists across requests like the learned-speed table (unlike incidents, which
 * arrive per request).
 */
let _weatherFactor = 1;

// Coordinate snapping to deduplicate near-identical intersection nodes
const COORD_SNAP_EPSILON = 1e-7;

function snapCoord(val: number): string {
  return (Math.round(val / COORD_SNAP_EPSILON) * COORD_SNAP_EPSILON).toFixed(7);
}

function makeNodeKey(lat: number, lon: number): string {
  return `${snapCoord(lat)},${snapCoord(lon)}`;
}

function calculateDistance(p1: [number, number], p2: [number, number]): number {
  const R = 6371;
  const [lat1, lon1] = p1.map((x) => (x * Math.PI) / 180);
  const [lat2, lon2] = p2.map((x) => (x * Math.PI) / 180);
  const dLat = lat2 - lat1;
  const dLon = lon2 - lon1;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function buildGraph(
  geojsonPath: string,
  landmarkCount: number = DEFAULT_LANDMARK_COUNT,
  freeFlowFactors: Readonly<Record<HighwayType, number>> = DEFAULT_FREE_FLOW_FACTORS,
  driveSide: DriveSide = DEFAULT_DRIVE_SIDE,
  speedProfileRatio: number | null = null
): Map<string, WorkerNode> {
  const data: FeatureCollection = JSON.parse(fs.readFileSync(geojsonPath, "utf8"));
  const nodes = new Map<string, WorkerNode>();

  function getOrCreate(id: string, lat: number, lon: number): WorkerNode {
    let node = nodes.get(id);
    if (!node) {
      node = { id, lat, lon, edges: [], degree: 0, index: -1, altIndex: -1 };
      nodes.set(id, node);
    }
    return node;
  }

  for (const [index, feature] of data.features.entries()) {
    if (feature.geometry.type !== "LineString") continue;

    // Skip access-restricted roads (private estates, gated communities)
    const accessTag = feature.properties?.access;
    const motorVehicleTag = feature.properties?.motor_vehicle;
    if (
      accessTag === "private" ||
      accessTag === "no" ||
      motorVehicleTag === "private" ||
      motorVehicleTag === "no"
    ) {
      continue; // skip this feature entirely
    }

    const coords = (feature.geometry as LineString).coordinates;
    const rawHighway = feature.properties?.highway || "residential";
    const highway: HighwayType = VALID_HIGHWAYS.has(rawHighway)
      ? (rawHighway as HighwayType)
      : "residential";
    const freeFlowFactor = freeFlowFactors[highway];
    const surface: string = feature.properties?.surface || "unknown";
    const onewayDir = parseOneway(feature.properties?.oneway);
    const isRoundabout = feature.properties?.junction === "roundabout";
    const effectiveOneway = isRoundabout ? "forward" : onewayDir;
    const roundaboutFactor = isRoundabout ? 0.5 : 1;
    const forwardSpeed = resolveMaxSpeed(feature.properties, highway, "forward") * roundaboutFactor;
    const backwardSpeed =
      resolveMaxSpeed(feature.properties, highway, "backward") * roundaboutFactor;
    // Exactly GraphBuilder's, so OSM way ids match restriction from/to and a
    // road without one is named after its place in the file.
    const streetId = String(
      feature.properties?.id || feature.properties?.["@id"] || `feature-${index}`
    );
    const smoothnessFactor = parseSmoothness(feature.properties?.smoothness);
    const rawLanes = parseInt(feature.properties?.lanes ?? "1", 10);
    const lanes = isNaN(rawLanes) || rawLanes < 1 ? 1 : rawLanes;
    const capacity = lanes * 1800; // HCM: 1800 veh/hour per lane

    // A way-level traffic_calming tag caps the free-flow speed for the whole
    // segment (mirrors GraphBuilder.ts — see cost.ts for why this is a speed
    // cap rather than a node delay).
    const wayCalming = feature.properties?.traffic_calming;
    const calmingSpeedCap =
      wayCalming && wayCalming !== "no" ? TRAFFIC_CALMING_MAX_SPEED_KMH : Infinity;

    for (let i = 0; i < coords.length - 1; i++) {
      const [lon1, lat1] = coords[i];
      const [lon2, lat2] = coords[i + 1];

      const id1 = makeNodeKey(lat1, lon1);
      const id2 = makeNodeKey(lat2, lon2);

      const node1 = getOrCreate(id1, lat1, lon1);
      const node2 = getOrCreate(id2, lat2, lon2);

      const distance = calculateDistance([lat1, lon1], [lat2, lon2]);
      const bearing = bearingDegrees([lat1, lon1], [lat2, lon2]);

      // Forward edge (node1 → node2): skip if reverse one-way
      if (effectiveOneway !== "reverse") {
        const forwardEdgeId = `${id1}-${id2}`;
        node1.edges.push({
          id: forwardEdgeId,
          streetId,
          startNodeId: id1,
          endNodeId: id2,
          endNode: node2,
          index: -1, // assigned once the graph is complete
          distance,
          bearing,
          oneway: effectiveOneway === "forward",
          maxSpeed: forwardSpeed,
          freeFlowSpeed: Math.min(forwardSpeed * freeFlowFactor, calmingSpeedCap),
          surface,
          highway,
          lanes,
          capacity,
          smoothnessFactor,
          baseTravelTime: 0, // filled in after the graph is fully built
          nodeDelayH: 0, // filled in after node controls are collected
        });
      }

      // Reverse edge (node2 → node1): skip if forward one-way
      if (effectiveOneway !== "forward") {
        const reverseEdgeId = `${id2}-${id1}`;
        node2.edges.push({
          id: reverseEdgeId,
          streetId,
          startNodeId: id2,
          endNodeId: id1,
          endNode: node1,
          index: -1, // assigned once the graph is complete
          distance,
          bearing: (bearing + 180) % 360,
          oneway: effectiveOneway === "reverse",
          maxSpeed: backwardSpeed,
          freeFlowSpeed: Math.min(backwardSpeed * freeFlowFactor, calmingSpeedCap),
          surface,
          highway,
          lanes,
          capacity,
          smoothnessFactor,
          baseTravelTime: 0, // filled in after the graph is fully built
          nodeDelayH: 0, // filled in after node controls are collected
        });
      }
    }
  }

  // Compute max speed across all edges for admissible heuristic, and precompute
  // each edge's static base travel time now that every node's outbound-edge
  // count (the BPR flow proxy) is final. `node.edges.length` here is the start
  // node's outbound count — identical to the main thread's flow proxy.
  let maxSpeed = 0;
  for (const node of nodes.values()) {
    const flow = node.edges.length;
    for (const edge of node.edges) {
      if (edge.freeFlowSpeed > maxSpeed) maxSpeed = edge.freeFlowSpeed;
      edge.baseTravelTime = computeBaseTravelTime(edge, flow);
    }
  }
  // Scaled like GraphBuilder's: a learned speed may reach freeFlowSpeed × ratio.
  const maxNetworkSpeed = (maxSpeed > 0 ? maxSpeed : 110) * (speedProfileRatio ?? 1);

  // Second pass: mark traffic signal nodes and collect node controls (stop,
  // give-way, crossings, level crossings, point traffic-calming) — mirrors
  // GraphBuilder.ts's third pass so both sides derive identical delays.
  const nodeControls = new Map<string, NodeControl>();
  const controlGrid: { current: SnapGrid<WorkerNode> | null } = { current: null };
  for (const feature of data.features) {
    if (feature.geometry.type !== "Point") continue;
    const props = feature.properties ?? {};
    const controls = parseNodeControls(props);
    if (controls.length === 0) continue;

    const [lon, lat] = (feature.geometry as { type: "Point"; coordinates: number[] }).coordinates;
    const nearest = findControlNode(nodes, controlGrid, lat, lon);
    if (!nearest) continue;

    for (const control of controls) {
      if (control.kind === "traffic_signals") nearest.trafficSignal = true;
      nodeControls.set(nearest.id, mergeNodeControl(nodeControls.get(nearest.id), control));
    }
  }

  // Third pass: precompute each edge's node-control delay now that every
  // node's control (if any) is known. Depends on the APPROACH edge's own
  // highway class, so it lives on the edge rather than the node (see cost.ts).
  for (const node of nodes.values()) {
    for (const edge of node.edges) {
      edge.nodeDelayH = nodeDelayHours(
        nodeControls.get(edge.endNodeId),
        edge.highway as HighwayType
      );
    }
  }

  // Fourth pass: search indices, node degrees and turn bans — mirrors
  // PathfindingEngine's indexing and GraphBuilder's stampNodeDegrees /
  // buildTurnBans.
  let nodeIndex = 0;
  let edgeIndex = 0;
  for (const node of nodes.values()) {
    node.index = nodeIndex++;
    for (const edge of node.edges) edge.index = edgeIndex++;
  }
  stampWorkerNodeDegrees(nodes);
  const restrictions: TurnRestriction[] = [];
  for (const feature of data.features) {
    const parsed = parseTurnRestriction(feature.properties ?? {}, feature.geometry, makeNodeKey);
    if (parsed) restrictions.push(parsed);
  }
  const turnBans = buildWorkerTurnBans(nodes, restrictions);

  // ALT landmark preprocessing over the static base costs (see
  // ../modules/pathfinding/landmarks.ts for the admissibility argument).
  const landmarks = buildWorkerLandmarks(nodes, landmarkCount, speedProfileRatio);
  _landmarks = landmarks;
  _inputs.set(nodes, { turnBans, driveSide, maxNetworkSpeed, landmarks, speedProfileRatio });

  return nodes;
}

/** Mirrors `GraphBuilder.stampNodeDegrees`: distinct neighbours, in or out. */
function stampWorkerNodeDegrees(nodes: Map<string, WorkerNode>): void {
  for (const node of nodes.values()) {
    const seen: string[] = [];
    for (const edge of node.edges) {
      if (!seen.includes(edge.endNodeId)) seen.push(edge.endNodeId);
    }
    node.degree = seen.length;
  }
  for (const node of nodes.values()) {
    for (const edge of node.edges) {
      const end = nodes.get(edge.endNodeId)!;
      if (!end.edges.some((e) => e.endNodeId === edge.startNodeId)) end.degree++;
    }
  }
}

/** Mirrors `GraphBuilder.buildTurnBans`. */
function buildWorkerTurnBans(
  nodes: Map<string, WorkerNode>,
  restrictions: TurnRestriction[]
): Map<string, Set<string>> {
  if (restrictions.length === 0) return new Map();
  const viaIds = new Set(restrictions.map((r) => r.via));
  const incoming = new Map<string, TurnGraphEdge[]>();
  for (const node of nodes.values()) {
    for (const edge of node.edges) {
      if (!viaIds.has(edge.endNodeId)) continue;
      let list = incoming.get(edge.endNodeId);
      if (!list) {
        list = [];
        incoming.set(edge.endNodeId, list);
      }
      list.push(edge);
    }
  }
  return resolveTurnBans(
    restrictions,
    (id) => incoming.get(id) ?? [],
    (id) => nodes.get(id)?.edges ?? []
  );
}

/**
 * Resolves a Point feature's coordinate to a graph node — mirrors
 * `GraphBuilder.findControlNode`: an exact snapped-key lookup handles the vast
 * majority of control points in O(1) (they share a coordinate with a way
 * vertex); a miss goes to a {@link SnapGrid} bounded by `MAX_CONTROL_SNAP_KM`,
 * which returns what a linear nearest-node scan would without visiting every
 * node (fleetsim-all-mlgo). The grid is built lazily on the first miss.
 */
function findControlNode(
  nodes: Map<string, WorkerNode>,
  grid: { current: SnapGrid<WorkerNode> | null },
  lat: number,
  lon: number
): WorkerNode | null {
  const exact = nodes.get(makeNodeKey(lat, lon));
  if (exact) return exact;
  grid.current ??= new SnapGrid(
    nodes.values(),
    (node) => [node.lat, node.lon] as const,
    MAX_CONTROL_SNAP_KM
  );
  const position: [number, number] = [lat, lon];
  return grid.current.nearestWithin(lat, lon, (node) =>
    calculateDistance(position, [node.lat, node.lon])
  );
}

/**
 * Assigns sorted-order ALT indices to `nodes`, builds the transient
 * forward/reverse CSR adjacency over the precomputed base travel times, and
 * runs the landmark Dijkstras.
 *
 * Mirrors `GraphBuilder.buildLandmarks` — same index order, same edge filter
 * (`smoothnessFactor === 0` excluded, exactly as the A* loop excludes them),
 * same selection — so both sides derive identical tables from identical GeoJSON.
 */
function buildWorkerLandmarks(
  nodes: Map<string, WorkerNode>,
  requested: number,
  speedProfileRatio: number | null
): LandmarkIndex | null {
  const nodeCount = nodes.size;
  if (requested <= 0 || nodeCount === 0) return null;

  // Stamp the index onto the nodes themselves; the CSR pass then resolves an
  // edge's target through the existing node map instead of a second side table.
  const order = sortedNodeIds(nodes.keys());
  for (let i = 0; i < order.length; i++) {
    nodes.get(order[i])!.altIndex = i;
  }

  let capacity = 0;
  for (const node of nodes.values()) capacity += node.edges.length;

  const from = new Int32Array(capacity);
  const to = new Int32Array(capacity);
  const weight = new Float64Array(capacity);
  let edgeCount = 0;
  for (const node of nodes.values()) {
    const sourceIndex = node.altIndex;
    for (const edge of node.edges) {
      if (edge.smoothnessFactor === 0) continue;
      const target = nodes.get(edge.endNodeId);
      if (target === undefined) continue;
      from[edgeCount] = sourceIndex;
      to[edgeCount] = target.altIndex;
      // + the static node-control delay, exactly as GraphBuilder.buildLandmarks.
      weight[edgeCount] =
        landmarkLowerBoundCost(
          edge.baseTravelTime,
          edge.distance,
          edge.freeFlowSpeed,
          speedProfileRatio
        ) + edge.nodeDelayH;
      edgeCount++;
    }
  }

  const { forward, reverse } = buildCsrPair(nodeCount, from, to, weight, edgeCount);
  return buildLandmarkIndex(forward, reverse, requested);
}

// ---------------------------------------------------------------------------
// Search (delegated to the packed-graph kernels)
// ---------------------------------------------------------------------------

/** What {@link buildGraph} derived besides the nodes, kept until they are packed. */
interface GraphInputs {
  turnBans: Map<string, Set<string>>;
  driveSide: DriveSide;
  maxNetworkSpeed: number;
  landmarks: LandmarkIndex | null;
  speedProfileRatio: number | null;
}

/**
 * Keyed by the node map rather than held module-level because tests build
 * several graphs in one process.
 */
const _inputs = new WeakMap<Map<string, WorkerNode>, GraphInputs>();
const _kernels = new WeakMap<Map<string, WorkerNode>, RouteKernel>();

/**
 * The compiled Blood kernels: next to the bundle in `dist/workers` (put there by
 * `build:worker`), or the committed one when this file runs from source.
 */
function kernelWasmPath(): string {
  const bundled = path.join(__dirname, "pathfinding-kernel.wasm");
  return fs.existsSync(bundled)
    ? bundled
    : path.join(__dirname, "..", "..", "kernel", "pathfinding.wasm");
}

/** Packs a graph from {@link buildGraph} and readies the requested kernel for it. */
function createRouteKernel(
  nodes: Map<string, WorkerNode>,
  kernel: PathfindingKernel = DEFAULT_PATHFINDING_KERNEL,
  onFallback?: (reason: string) => void,
  wasmPath: string = kernelWasmPath()
): RouteKernel {
  const inputs = _inputs.get(nodes);
  if (!inputs) throw new Error("createRouteKernel needs a graph from buildGraph");
  return new RouteKernel([...nodes.values()], { ...inputs, kernel, wasmPath, onFallback });
}

/**
 * The kernel of an in-process graph, created on first use: A*, because the tests
 * that use these graphs hold it against the main-thread search edge for edge.
 */
function kernelFor(nodes: Map<string, WorkerNode>): RouteKernel {
  let kernel = _kernels.get(nodes);
  if (!kernel) {
    kernel = createRouteKernel(nodes, "blood");
    _kernels.set(nodes, kernel);
  }
  return kernel;
}

/** {@link RouteKernel.findRoute} on an in-process graph. */
function findRoute(
  nodes: Map<string, WorkerNode>,
  startId: string,
  endId: string,
  incidentEdges?: Record<string, number>,
  restrictedHighways?: string[],
  arrival?: WorkerArrival
): { edgeIds: string[]; distance: number } | null {
  const kernel = kernelFor(nodes);
  kernel.graph.setWeatherFactor(_weatherFactor);
  const route = kernel.findRoute(startId, endId, incidentEdges, restrictedHighways, arrival);
  _lastExpandedNodes = kernel.expanded;
  return route;
}

/** {@link FlatGraph.setSpeedOverrides} on an in-process graph. */
function applySpeedOverrides(nodes: Map<string, WorkerNode>, table: SpeedTable): void {
  kernelFor(nodes).graph.setSpeedOverrides(table);
}

/**
 * Sets the global weather speed factor for in-process graphs, clamped to
 * `(0, 1]` like `PathfindingEngine.setWeatherFactor` (see the admissibility note
 * in `pathfinding/cost.ts`).
 */
function applyWeatherFactor(factor: number): void {
  _weatherFactor = clampWeatherFactor(factor);
}

// ---------------------------------------------------------------------------
// Worker bootstrap
// ---------------------------------------------------------------------------

if (parentPort) {
  const port = parentPort;
  const {
    geojsonPath,
    landmarkCount,
    freeFlowFactors,
    driveSide,
    speedProfileRatio,
    kernel = DEFAULT_PATHFINDING_KERNEL,
  } = workerData as PathfindingWorkerData;
  // The object graph is only a stepping stone: once packed it is unreachable, so
  // the worker holds the packed graph and the node ids and nothing else.
  const routes = createRouteKernel(
    buildGraph(
      geojsonPath,
      usesHierarchy(kernel) ? 0 : landmarkCount,
      freeFlowFactors,
      driveSide,
      speedProfileRatio ?? null
    ),
    kernel,
    (reason) => port.postMessage({ type: "kernelFallback", reason })
  );
  _landmarks = null;

  port.on(
    "message",
    (msg: {
      type: string;
      id: number;
      startId: string;
      endId: string;
      incidentEdges?: Record<string, number>;
      restrictedHighways?: string[];
      indices?: Int32Array;
      speeds?: Float32Array;
      factor?: number;
      arrival?: WorkerArrival;
    }) => {
      if (msg.type === "speedProfile") {
        routes.graph.setSpeedOverrides({ indices: msg.indices!, speeds: msg.speeds! });
        return;
      }
      if (msg.type === "weather") {
        routes.graph.setWeatherFactor(clampWeatherFactor(msg.factor ?? 1));
        return;
      }
      if (msg.type === "findRoute") {
        const { startId, endId, incidentEdges, restrictedHighways, arrival } = msg;
        let route = routes.findRoute(startId, endId, incidentEdges, restrictedHighways, arrival);
        // Fallback: if no route found with highway restrictions, retry without
        if (!route && restrictedHighways && restrictedHighways.length > 0) {
          route = routes.findRoute(startId, endId, incidentEdges, undefined, arrival);
        }
        port.postMessage({ type: "result", id: msg.id, route });
      }
    }
  );
}

// Export for testing. computeBaseTravelTime/applyDynamicCost are re-exported from
// the shared cost module so the equivalence test can assert the worker uses the
// exact same canonical functions as the main thread (they are now the same
// reference, not a hand-synced copy).
export {
  buildGraph,
  createRouteKernel,
  findRoute,
  applySpeedOverrides,
  applyWeatherFactor,
  calculateDistance,
  computeBaseTravelTime,
  applyDynamicCost,
};
export type { WorkerNode, WorkerEdge, WorkerArrival };

/** Nodes expanded by the most recent `findRoute` call. Test/benchmark hook. */
export function lastExpandedNodes(): number {
  return _lastExpandedNodes;
}

/** The ALT heuristic for the last `buildGraph` call, if any. Test hook. */
export function landmarkHeuristic(): AltHeuristic | null {
  return _landmarks ? new AltHeuristic(_landmarks) : null;
}
