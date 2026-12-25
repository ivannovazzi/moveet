// ─── WebSocket Contract for Moveet ──────────────────────────────────
// Single source of truth for the simulator -> UI WebSocket message
// contract. The simulator's WebSocketBroadcaster is typed against
// WsMessageMap; the UI parses against the derived WebSocketMessage union.

import type {
  VehicleDTO,
  VehicleType,
  Position,
  SimulationStatus,
  StartOptions,
  Fleet,
  IncidentDTO,
  IncidentType,
  ReplayStatus,
  ClockState,
  AnalyticsSnapshot,
  GeoFence,
  GeoFenceEvent,
  JobDTO,
  Route,
  Waypoint,
  SubscribeFilter,
  BoundingBox,
  DeviceFaultConfig,
  ConditionDTO,
  WeatherDTO,
} from "./index";
import type { MapJob, MapMeta, RepeatableRunStatus, ScenarioRunResult } from "./rest";

// ─── UI/producer-shared payload shapes ──────────────────────────────
// These moved out of the UI so both producer (simulator) and consumer
// (UI) reference one definition.

/**
 * Heat zone GeoJSON-style feature broadcast on the `heatzones` channel.
 * Matches the simulator's `HeatZoneFeature` shape exactly.
 */
export interface Heatzone {
  type: "Feature";
  properties: {
    id: string;
    intensity: number;
    timestamp: string;
    radius: number;
  };
  geometry: {
    type: "Polygon";
    coordinates: Position[];
  };
}

/**
 * Why a vehicle's route changed.
 *
 * Needed because "this vehicle got a new route" is ambiguous on its own: an
 * incident reroute keeps driving the same trip, whereas an operator dispatch
 * replaces it. `JobManager` uses this to tell its own assignment apart from a
 * vehicle being taken off its job mid-trip.
 */
export type DirectionReason =
  /** Single-destination dispatch (`POST /direction`). */
  | "dispatch"
  /** Multi-stop route set, including a job assignment. */
  | "waypoints"
  /** The simulator picked the next wander destination itself. */
  | "random"
  /** Same trip, new path around an incident. */
  | "reroute";

/**
 * The composition of a route's ETA, in seconds, plus the two signals that say
 * how much to trust it. Emitted alongside `eta` on the `direction` channel.
 *
 * `drivingSeconds + nodeDelaySeconds + turnSeconds` equals the ETA, so a client
 * can render the split without re-deriving anything.
 */
export interface EtaBreakdown {
  /** Seconds moving along the route's edges. */
  drivingSeconds: number;
  /** Seconds waiting at node controls: signals, stops, give-ways, crossings. */
  nodeDelaySeconds: number;
  /** Seconds charged for turn manoeuvres between consecutive edges. */
  turnSeconds: number;
  /** The global weather speed multiplier (0, 1] the driving seconds were priced at. */
  weatherFactor: number;
  /**
   * Fraction [0, 1] of route distance whose edges had a learned speed profile.
   * 0 means the ETA rests entirely on OSM speed limits and free-flow factors;
   * 1 means it rests on observed traversals.
   */
  learnedDistanceShare: number;
}

/**
 * A refreshed ETA for a vehicle whose route has NOT changed, broadcast on the
 * `eta` channel.
 *
 * Exists because the `direction` event carries the whole route, and re-sending
 * every route just to correct a number would be wasteful — but an ETA priced at
 * one weather factor is wrong once that factor moves, and a UI that shows the
 * composition would otherwise claim weather has no effect while the ETA it sits
 * under has just grown. This carries the corrected figures alone.
 */
export interface VehicleEtaUpdate {
  vehicleId: string;
  /** Whole-route ETA in seconds, repriced at the current network state. */
  eta: number;
  etaBreakdown: EtaBreakdown;
}

/**
 * A vehicle's active route + ETA, broadcast on the `direction` channel and
 * carried in `ResetPayload.directions`. `eta` is optional because the
 * simulator's reset-time direction snapshot may omit it.
 */
export interface VehicleDirection {
  vehicleId: string;
  route: Route;
  eta?: number;
  /**
   * Where the ETA's seconds go, so a client can explain the number rather than
   * just print it. Optional: a reset-time snapshot or an older simulator may
   * omit it.
   */
  etaBreakdown?: EtaBreakdown;
  waypoints?: Waypoint[];
  currentWaypointIndex?: number;
  /**
   * Why this route was set. Optional for backward compatibility: a reset-time
   * snapshot describes an existing route rather than a change.
   */
  reason?: DirectionReason;
}

/**
 * How a road runs compared with its free-flow speed: 1 free, 2 slow, 3 heavy,
 * 4 jammed. 0 is a road nothing is known about, and takes back an earlier level.
 * 5 is a road an incident closes: a piece from the junction before the closure to
 * the one after it, on top of the longer one it lies in.
 */
export type TrafficLevel = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * The traffic on a piece of road in one direction. `way` is the place of the
 * road among the features of `GET /network`; `from` and `to` are places in its
 * coordinates, in driving order, so `from > to` is the direction against the way.
 * The same three numbers always name the same piece while a map is loaded.
 */
export type TrafficRoad = [way: number, from: number, to: number, level: TrafficLevel];

/** `GET /traffic`: every piece of road with a level above 0. */
export interface TrafficSnapshot {
  /** The last `traffic` frame this already includes. */
  seq: number;
  /** Number of features in the `GET /network` that `way` refers to. */
  ways: number;
  /** The side of the road traffic keeps to. */
  driveSide: "left" | "right";
  roads: TrafficRoad[];
}

/**
 * The `traffic` channel: the pieces whose level changed. `seq` goes up by one
 * per frame. After a gap, which a reset or a map switch also makes, read
 * `GET /traffic` again.
 */
export interface TrafficChanges {
  seq: number;
  roads: TrafficRoad[];
}

/**
 * A recording row as surfaced to the UI by the `/recordings` listing.
 */
export interface RecordingFile {
  /** Id in the simulator's database. Absent when persistence is off. */
  id?: number;
  fileName: string;
  /** Path as the simulator stores it, e.g. `recordings/<fileName>`. */
  filePath: string;
  fileSize: number;
  modifiedAt: string;
  /** Recorded time in ms. This and the fields below come from the database, like `id`. */
  duration?: number;
  eventCount?: number;
  startTime?: string;
  createdAt?: string;
  /** Number of vehicles captured. */
  vehicleCount?: number;
  /** True when produced by the headless historical generator. */
  generated: boolean;
}

/**
 * The recording row carried by the `generate:complete` WS payload. Built from
 * the recording metadata (or a persisted stateStore row), so it exposes the
 * metadata/db fields rather than the `/recordings` listing fields. Matches
 * what `eventWiring` actually emits.
 */
export interface GeneratedRecording {
  id?: number;
  filePath: string;
  duration: number;
  eventCount: number;
  fileSize: number;
  vehicleCount: number;
  startTime: string;
  createdAt?: string;
}

/** Loosely-typed payload carried by every `scenario:*` channel. */
export interface ScenarioEventPayload {
  type?: string;
  index?: number;
  at?: number;
  action?: { type: string };
  name?: string;
  eventCount?: number;
  elapsed?: number;
  eventsExecuted?: number;
  /** On `scenario:event-error`: why the action failed. */
  error?: string;
  /** On `scenario:completed` and `scenario:stopped`: how the run was graded. */
  run?: ScenarioRunResult;
  /** On the same two: the tempo the run had, and the one from before it, now back in force. */
  tempo?: { during: number; after: number };
}

// ─── WS payload interfaces (moved from apps/ui/src/utils/wsTypes.ts) ─

export interface ResetPayload {
  vehicles: VehicleDTO[];
  directions: VehicleDirection[];
}

export interface WaypointReachedPayload {
  vehicleId: string;
  waypointIndex: number;
  waypointLabel?: string;
  remaining: number;
}

export interface RouteCompletedPayload {
  vehicleId: string;
}

export interface IncidentClearedPayload {
  id: string;
  /** `expired` when its time was up, `manual` when somebody removed it. */
  reason: string;
  /** What ended, and where. Missing in recordings made before they were sent. */
  type?: IncidentType;
  position?: Position;
}

export interface VehicleReroutedPayload {
  vehicleId: string;
  incidentId: string;
}

export interface GenerateProgressPayload {
  jobId: string;
  step: number;
  totalSteps: number;
  pct: number;
}

export interface GenerateCompletePayload {
  jobId: string;
  recording: GeneratedRecording;
}

/** A recording had to end. What was written before is kept and can be played. */
export interface RecordingErrorPayload {
  error: string;
  filePath: string;
}

export interface GenerateErrorPayload {
  jobId: string;
  error: string;
}

export interface FleetDeletedPayload {
  id: string;
}

export interface FleetAssignedPayload {
  fleetId: string | null;
  vehicleIds: string[];
}

export interface JobDeletedPayload {
  id: string;
}

/**
 * Map library hot-swap progress, broadcast on the `map` channel.
 *
 * - `switching`: a swap to `map` started; the simulation is paused.
 * - `active`: `map` is now the active network (also sent to each client on
 *   connect). Clients refetch `/network`, `/roads`, `/pois` and `/buildings`
 *   when the id differs from the one they loaded.
 *   Sent again for the same id when the map got its land: `map.hasLand` is
 *   then true, and clients refetch `/land` only.
 * - `error`: the swap to `error`'s target failed; `map` is the map that stayed
 *   active.
 */
export interface MapStatusPayload {
  status: "switching" | "active" | "error";
  map: MapMeta;
  error?: string;
}

// ─── Message map: the canonical contract ────────────────────────────
// Maps each WS message `type` to the `data` payload it carries. The
// no-data control frames (`connect`/`disconnect`) are intentionally
// absent here and modeled separately in WebSocketMessage below.

export interface WsMessageMap {
  vehicle: VehicleDTO;
  vehicles: VehicleDTO[];
  status: SimulationStatus;
  options: StartOptions;
  heatzones: Heatzone[];
  direction: VehicleDirection;
  reset: ResetPayload;
  "fleet:created": Fleet;
  "fleet:deleted": FleetDeletedPayload;
  "fleet:assigned": FleetAssignedPayload;
  "job:created": JobDTO;
  /** Any lifecycle transition — assignment, status change, SLA flag flip. */
  "job:updated": JobDTO;
  /** Fires once, the moment a job passes its SLA deadline unfinished. */
  "job:sla-breach": JobDTO;
  "job:deleted": JobDeletedPayload;
  "waypoint:reached": WaypointReachedPayload;
  "route:completed": RouteCompletedPayload;
  "incident:created": IncidentDTO;
  "incident:cleared": IncidentClearedPayload;
  "vehicle:rerouted": VehicleReroutedPayload;
  "replay:status": ReplayStatus;
  "generate:progress": GenerateProgressPayload;
  "generate:complete": GenerateCompletePayload;
  "generate:error": GenerateErrorPayload;
  "recording:error": RecordingErrorPayload;
  clock: ClockState;
  traffic: TrafficChanges;
  analytics: AnalyticsSnapshot;
  "geofence:event": GeoFenceEvent;
  /** The set of geofences changed (created, edited, removed, or cleared). The whole list. */
  geofences: GeoFence[];
  "scenario:started": ScenarioEventPayload;
  "scenario:event": ScenarioEventPayload;
  /** A scenario action threw or was rejected. The run goes on, but it cannot pass. */
  "scenario:event-error": ScenarioEventPayload;
  "scenario:paused": ScenarioEventPayload;
  "scenario:resumed": ScenarioEventPayload;
  "scenario:completed": ScenarioEventPayload;
  "scenario:stopped": ScenarioEventPayload;
  /** A repeatable run started, moved on or ended. */
  "scenario:repeatable": RepeatableRunStatus;
  /** Device fault-injection configuration changed (startup or runtime edit). */
  "faults:config": DeviceFaultConfig;
  /** The set of conditions changed (created, removed, or expired). The whole list. */
  conditions: ConditionDTO[];
  /** The global weather speed factor changed (live poll, or a manual override set/cleared). */
  weather: WeatherDTO;
  /**
   * Routes repriced without changing: every routed vehicle's corrected ETA and
   * breakdown. Sent when the weather factor moves, so a client's ETA
   * composition never contradicts the live ETA sitting above it.
   */
  eta: VehicleEtaUpdate[];
  /** Map library hot-swap progress (and the active map, on connect). */
  map: MapStatusPayload;
  /** Map build job state change or progress (`POST /maps`). */
  mapjob: MapJob;
  /**
   * Signals that changed colour, as `[signal id, state]` (see `SignalDTO`).
   * Sent only to clients whose subscribe filter has `signals: true`.
   */
  signals: SignalUpdate[];
}

export type SignalUpdate = [id: string, state: string];

/** Every data-carrying WS message type. */
export type WsDataMessageType = keyof WsMessageMap;

/** Control frames that carry no `data`. */
export type WsControlMessageType = "connect" | "disconnect";

/** Every WS message type, data-carrying or control. */
export type WsMessageType = WsDataMessageType | WsControlMessageType;

/**
 * Discriminated union of every WebSocket message, derived from WsMessageMap.
 * Data-carrying variants are `{ type; data }`; control frames are `{ type }`.
 */
export type WebSocketMessage =
  | {
      [K in WsDataMessageType]: { type: K; data: WsMessageMap[K] };
    }[WsDataMessageType]
  | { type: "connect" }
  | { type: "disconnect" };

/** The set of valid data-carrying message types, for runtime validation. */
const DATA_MESSAGE_TYPES: ReadonlySet<string> = new Set<WsDataMessageType>([
  "vehicle",
  "vehicles",
  "status",
  "options",
  "heatzones",
  "direction",
  "reset",
  "fleet:created",
  "fleet:deleted",
  "fleet:assigned",
  "job:created",
  "job:updated",
  "job:sla-breach",
  "job:deleted",
  "waypoint:reached",
  "route:completed",
  "incident:created",
  "incident:cleared",
  "vehicle:rerouted",
  "replay:status",
  "generate:progress",
  "generate:complete",
  "generate:error",
  "recording:error",
  "clock",
  "traffic",
  "analytics",
  "geofence:event",
  "geofences",
  "scenario:started",
  "scenario:event",
  "scenario:event-error",
  "scenario:paused",
  "scenario:resumed",
  "scenario:completed",
  "scenario:stopped",
  "scenario:repeatable",
  "faults:config",
  "conditions",
  "weather",
  "eta",
  "map",
  "mapjob",
  "signals",
]);

/**
 * Type guard validating a parsed WebSocket message's outer structure.
 * Control frames (`connect`/`disconnect`) need only a `type`; every other
 * known type must carry a `data` field. Unknown types are rejected.
 */
export function isValidMessage(msg: unknown): msg is WebSocketMessage {
  if (typeof msg !== "object" || msg === null) return false;
  const message = msg as { type?: unknown; data?: unknown };

  if (typeof message.type !== "string") return false;

  if (message.type === "connect" || message.type === "disconnect") {
    return true;
  }

  if (DATA_MESSAGE_TYPES.has(message.type)) {
    return "data" in message;
  }

  return false;
}

// ─── Stricter validators for the high-risk vehicle hot path ─────────

/** True when `n` is a real, finite number (rejects NaN/Infinity/non-number). */
function isFiniteNumber(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/**
 * Validates that a VehicleDTO carries finite numeric position/speed/heading,
 * so NaN/Infinity positions never reach the GL layer. Returns false for any
 * malformed vehicle instead of throwing.
 */
export function isValidVehicleDTO(v: unknown): v is VehicleDTO {
  if (typeof v !== "object" || v === null) return false;
  const vehicle = v as {
    position?: unknown;
    speed?: unknown;
    heading?: unknown;
  };
  if (!Array.isArray(vehicle.position) || vehicle.position.length < 2) return false;
  return (
    isFiniteNumber(vehicle.position[0]) &&
    isFiniteNumber(vehicle.position[1]) &&
    isFiniteNumber(vehicle.speed) &&
    isFiniteNumber(vehicle.heading)
  );
}

// ─── Inbound: SubscribeFilter validation ────────────────────────────

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

const VEHICLE_TYPES: ReadonlySet<string> = new Set<VehicleType>([
  "car",
  "truck",
  "motorcycle",
  "ambulance",
  "bus",
]);

function isBoundingBox(v: unknown): v is BoundingBox {
  if (typeof v !== "object" || v === null) return false;
  const b = v as Record<string, unknown>;
  return (
    isFiniteNumber(b.minLat) &&
    isFiniteNumber(b.maxLat) &&
    isFiniteNumber(b.minLng) &&
    isFiniteNumber(b.maxLng)
  );
}

/**
 * Validates and narrows an untrusted inbound `subscribe` filter. Returns a
 * sanitized SubscribeFilter (dropping any unknown/invalid criteria), or null
 * if the payload is not a usable filter object. Server-side guard so a
 * malformed client filter can never reach the broadcaster's filtering logic.
 */
export function parseSubscribeFilter(input: unknown): SubscribeFilter | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== "object") return null;

  const raw = input as Record<string, unknown>;
  const filter: SubscribeFilter = {};

  if (raw.fleetIds !== undefined) {
    if (!isStringArray(raw.fleetIds)) return null;
    filter.fleetIds = raw.fleetIds;
  }

  if (raw.vehicleTypes !== undefined) {
    if (!Array.isArray(raw.vehicleTypes)) return null;
    if (!raw.vehicleTypes.every((t) => typeof t === "string" && VEHICLE_TYPES.has(t))) {
      return null;
    }
    filter.vehicleTypes = raw.vehicleTypes as VehicleType[];
  }

  if (raw.bbox !== undefined) {
    if (!isBoundingBox(raw.bbox)) return null;
    filter.bbox = raw.bbox;
  }

  if (raw.outside !== undefined) {
    if (typeof raw.outside !== "boolean") return null;
    filter.outside = raw.outside;
  }

  if (raw.follow !== undefined) {
    if (typeof raw.follow !== "string") return null;
    filter.follow = raw.follow;
  }

  if (raw.signals !== undefined) {
    if (typeof raw.signals !== "boolean") return null;
    filter.signals = raw.signals;
  }

  if (raw.routeEdges !== undefined) {
    if (typeof raw.routeEdges !== "boolean") return null;
    filter.routeEdges = raw.routeEdges;
  }

  return filter;
}
