// ─── Re-exports from shared types ───────────────────────────────────
// These re-exports ensure all existing imports continue to work.
export type {
  Position,
  VehicleType,
  VehicleDTO,
  LaneOffset,
  ExportVehicle,
  VehicleUpdate,
  Fleet,
  TimeOfDay,
  ClockState,
  SimulationStatus,
  StartOptions,
  HighwayType,
  Node,
  Edge,
  Route,
  Waypoint,
  DirectionResult,
  POI,
  IncidentType,
  IncidentDTO,
  RecordingMetadata,
  ReplayStatus,
  VehicleStats,
  AnalyticsSummary,
  FleetAnalytics,
  AnalyticsSnapshot,
  SubscribeFilter,
  DeviceFaultKind,
  DeviceFaultInfo,
  DeviceFaultProfile,
  DeviceFaultConfig,
  DeviceFaultStatus,
  ConditionTarget,
  ConditionSpec,
  ConditionDTO,
  ConditionState,
  ParkSpec,
  StartPoint,
  EtaBreakdown,
  VehicleEtaUpdate,
  EdgeControl,
  TrafficModel,
  SignalDTO,
  SignalsDTO,
  TrafficStatsDTO,
} from "@moveet/shared-types";

// Re-export ExportVehicle under its old name for backwards compatibility
export type { ExportVehicle as DataVehicle } from "@moveet/shared-types";

// `export type { ... } from` re-exports without binding locally, so the shared
// types this file's own interfaces reference are imported separately.
import type { EtaBreakdown, LaneOffset } from "@moveet/shared-types";

// ─── Simulator-specific types ───────────────────────────────────────

import type {
  VehicleType,
  HighwayType,
  Edge,
  Route,
  Waypoint,
  StartOptions,
} from "@moveet/shared-types";

export type VehicleSize = "small" | "medium" | "large";

export interface VehicleProfile {
  type: VehicleType;
  minSpeed: number;
  maxSpeed: number;
  acceleration: number;
  deceleration: number;
  restrictedHighways: HighwayType[];
  ignoreHeatZones: boolean;
  size: VehicleSize;
  /** Job demand the vehicle can carry at once. */
  capacity: number;
}

export interface Vehicle {
  id: string;
  name: string;
  type: VehicleType;
  currentEdge: Edge;
  position: [number, number];
  speed: number;
  bearing: number;
  progress: number;
  edgeIndex?: number; // Cached index of current edge in route for performance
  dwellUntil?: number; // timestamp (ms) when vehicle should resume moving
  targetSpeed?: number; // desired speed, changes every few seconds
  fleetId?: string;
  /** Job demand this vehicle can carry; unset means its type's capacity. */
  capacity?: number;
  waypoints?: Waypoint[]; // ordered waypoint sequence for multi-stop routing
  currentWaypointIndex?: number; // index of current target waypoint in waypoints[]
  /**
   * Arbitrary source-provided metadata from the originating ExportVehicle.
   * Carried opaquely so it survives the sync egress back to the adapter/sinks.
   */
  sourceMetadata?: Record<string, unknown>;
}

// Time-of-day types
export interface TimeRange {
  start: number;
  end: number;
  demandMultiplier: number;
  affectedHighways: string[];
}

export interface TrafficProfile {
  name: string;
  timeRanges: TimeRange[];
}

export interface PathNode {
  id: string;
  gScore: number;
  fScore: number;
}

export interface RouteLeg {
  edges: Edge[];
  distance: number;
  waypointIndex: number; // which waypoint this leg leads to
}

export interface MultiStopRoute {
  legs: RouteLeg[];
  totalDistance: number;
}

export interface WaypointRequest {
  lat: number;
  lng: number;
  dwellTime?: number; // seconds to dwell at this waypoint (default: 10-60s random)
  label?: string;
}

export interface DirectionRequest {
  id: string;
  lat: number;
  lng: number;
  waypoints?: WaypointRequest[]; // if provided, lat/lng is ignored and waypoints are used
}

export interface Direction {
  vehicleId: string;
  route: Route;
  eta?: number;
  /** Where the ETA's seconds go. See the shared `EtaBreakdown`. */
  etaBreakdown?: EtaBreakdown;
  waypoints?: Waypoint[];
  currentWaypointIndex?: number;
}

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface HeatZoneProperties {
  id: string;
  intensity: number;
  timestamp: string;
  radius: number;
}

export interface HeatZone {
  /**
   * Stable unique id assigned when the zone is created (drawn or seeded), so
   * CRUD operations can target an individual zone and exported features keep a
   * stable id across broadcasts. Optional only so legacy/test-injected zones
   * that bypass the create path still typecheck.
   */
  id?: string;
  polygon: number[][];
  /**
   * Effective intensity (0-1) as broadcast/rendered. When time-of-day scaling
   * is active this is `baseIntensity` scaled by the traffic demand curve for
   * the current simulated hour; otherwise it equals `baseIntensity`.
   */
  intensity: number; // 0-1 scale
  /**
   * Intrinsic intensity the zone was created with, before any time-of-day
   * scaling. Kept separate so rescaling is idempotent (scaling always derives
   * from the base, never from an already-scaled value). Optional for
   * legacy/test-injected zones that bypass the create path.
   */
  baseIntensity?: number;
  /**
   * Where the zone came from:
   *  - "generated" — derived from road-network intersection density; the
   *    simulation owns its intensity, so it breathes with the clock.
   *  - "manual" — drawn (or explicitly re-intensified) by an operator; its
   *    intensity is left exactly as authored.
   * Optional for legacy/test-injected zones; treated as "generated" only when
   * a base intensity is present, so untagged zones are never rescaled.
   */
  origin?: "generated" | "manual";
  timestamp: string;
  /**
   * Representative radius (km) cached from the polygon bounding box when the
   * zone is created or its geometry changes, so export does not recompute the
   * haversine on every mutation broadcast. Optional for legacy/test-injected
   * zones that bypass the create path (export falls back to deriving it).
   */
  radius?: number;
}

export interface HeatZoneFeature {
  type: "Feature";
  properties: {
    id: string;
    intensity: number;
    timestamp: string;
    radius: number;
  };
  geometry: {
    type: "Polygon";
    coordinates: [number, number][];
  };
}

// ─── Incidents / Road Events ────────────────────────────────────────

export interface Incident {
  id: string;
  edgeIds: string[];
  type: "accident" | "closure" | "construction";
  severity: number; // 0-1
  speedFactor: number; // 0 = fully blocked, 0.1-0.3 = accident, 0.3-0.6 = construction
  startTime: number; // timestamp (ms)
  duration: number | null; // ms; null = until removed
  autoClears: boolean;
  position: [number, number]; // [lat, lng] on the first affected edge
}

// ─── Recording & Replay ─────────────────────────────────────────────

export type RecordingEventType =
  | "vehicle"
  | "incident"
  | "heatzone"
  | "spawn"
  | "despawn"
  | "direction"
  | "waypoint"
  | "route:completed"
  | "vehicle:rerouted"
  | "geofence"
  | "weather"
  | "simulation:start"
  | "simulation:stop"
  | "simulation:reset";

export interface RecordingHeader {
  format: "moveet-recording";
  /** 2 writes each road once and lets routes refer to it; 1 repeats it in every route. */
  version: 1 | 2;
  startTime: string; // ISO 8601
  vehicleCount: number;
  options: StartOptions;
  // ─── Optional fields for generated (headless) recordings ──────────
  // Present only when the recording was produced by HeadlessRunner raw mode.
  // Backward compatible: live recordings and existing files omit these.
  /** True when this recording was generated headlessly (fast-forward), not live-captured. */
  generated?: boolean;
  /** Simulated milliseconds advanced per step (raw/generated recordings). */
  stepMs?: number;
  /** Sim RNG seed used for reproducibility (best-effort; see HeadlessRunner). */
  seed?: number;
  /**
   * Per-vehicle source metadata (e.g. `{ devices: [{ id, deviceType }] }`) keyed
   * by vehicle id, captured once at generation time. Lets replay/emit fan out to
   * the real GPS device ids without bloating every snapshot. Present only for
   * generated recordings whose vehicles came from a source carrying metadata.
   */
  vehicleMeta?: Record<string, Record<string, unknown>>;
}

export interface RecordingEvent {
  timestamp: number; // ms since recording start
  type: RecordingEventType;
  data: Record<string, unknown>;
}

export interface VehicleSnapshot {
  id: string;
  /**
   * What the vehicle is called and what it is. A recording says so once per
   * vehicle, on its first snapshot, and again only when it changes. Recordings
   * made before names were kept have neither.
   */
  name?: string;
  type?: VehicleType;
  position: [number, number];
  speed: number;
  heading: number;
  edgeId: string;
  fleetId?: string;
  /** Metres above sea level. Not on a map without heights. */
  altitude?: number;
  /** Where on the road the vehicle is drawn. Not in raw recordings, which are data. */
  laneOffset?: LaneOffset;
}
