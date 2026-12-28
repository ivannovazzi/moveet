// ─── Shared Domain Types for Moveet ─────────────────────────────────
// Types used by 2 or more apps in the monorepo.
// App-specific types remain in their own type files.

// ─── Primitives ─────────────────────────────────────────────────────

/**
 * [latitude, longitude] coordinate pair.
 * Note: GeoFence.polygon uses the GeoJSON convention [longitude, latitude].
 */
export type Position = [number, number];

// ─── Vehicle Types ──────────────────────────────────────────────────

export type VehicleType = "car" | "truck" | "motorcycle" | "ambulance" | "bus";

/** Vehicle lengths, m. */
export const VEHICLE_LENGTH_M: Record<VehicleType, number> = {
  car: 4.5,
  truck: 8,
  motorcycle: 2.2,
  ambulance: 6,
  bus: 12,
};

/**
 * From a vehicle's position, which is its front bumper on the middle of the road,
 * to the middle of the vehicle in its lane: metres east, metres north, and the
 * degrees to add to its heading.
 */
export type LaneOffset = [east: number, north: number, turn: number];

/**
 * What keeps a vehicle standing. Binary frames send the place in this list, so
 * new reasons go at the end.
 *
 * - `signal`: a red light, at the stop line or in the queue behind it
 * - `queue`: other vehicles that stand, or no room for it beyond the junction
 * - `give_way`: a stop or give-way sign
 * - `turning`: turns round in the road
 * - `closure`: a closed road ahead
 * - `joining`: at the kerb, until there is a gap in the traffic
 * - `destination`: arrived at a stop of its trip, or at the end of it
 * - `no_route`: has nowhere to go, or no way there yet
 */
export const STANDING_REASONS = [
  "signal",
  "queue",
  "give_way",
  "turning",
  "closure",
  "joining",
  "destination",
  "no_route",
] as const;

export type StandingReason = (typeof STANDING_REASONS)[number];

export interface VehicleDTO {
  id: string;
  name: string;
  type: VehicleType;
  position: Position;
  speed: number;
  heading: number;
  fleetId?: string;
  /**
   * What to add to draw the vehicle in its lane. Positions are of the front
   * bumper and on the middle of the road, for everyone who works with distances.
   * Absent for a vehicle whose device has a fault profile: that is drawn where it
   * says it is.
   */
  laneOffset?: LaneOffset;
  /**
   * Metres above sea level, interpolated along the road. Absent on a map without
   * heights.
   */
  altitude?: number;
  /**
   * Seconds until the vehicle reaches the end of its active route, as of this
   * sample. Absent when it has no route.
   *
   * Priced by the routing cost model (learned or free-flow edge speeds capped
   * by the vehicle profile, node control delays, turn manoeuvres, weather), NOT
   * by `distance / speed`. It therefore does not swing with the vehicle's
   * instantaneous speed: a turn slowdown costs the seconds it actually costs on
   * the edge it happens on. The route-wide figure and its composition arrive
   * once per route on the `direction` channel; this is the live remainder.
   */
  etaSeconds?: number;
  /**
   * Why the vehicle stands still, which includes creeping up in a queue at less
   * than 0.5 km/h. Absent while it drives, while a condition parks it, and in
   * recordings.
   */
  standing?: StandingReason;
  /**
   * Device fix timestamp (epoch ms), as reported by the simulated device.
   * Present only for a vehicle whose device has a fault profile — a skewed
   * device clock is only observable if the sample carries its own timestamp.
   */
  timestamp?: number;
  /**
   * Device faults that shaped this sample. Present only for a vehicle whose
   * device has a fault profile, so the default (fault-free) wire shape is
   * unchanged.
   */
  faults?: DeviceFaultInfo;
}

// ─── Device fault injection ─────────────────────────────────────────
// Faults are properties of the simulated DEVICE (a GPS tracker that freezes,
// skews its clock, retransmits, or runs out of battery). This is a different
// concern from the adapter's realism engine, which models the TRANSPORT
// (correlated GPS noise, connectivity dropouts, jittered cadence). The two
// compose: a device fault is injected before the telemetry ever leaves the
// simulator, so it is visible on the WebSocket feed and in the adapter push.

export type DeviceFaultKind =
  | "frozen_gps"
  | "clock_skew"
  | "duplicate"
  | "out_of_order"
  | "battery_dead"
  | "teleport"
  | "gps_drift"
  | "signal_loss";

/** Fault annotation carried by a single telemetry sample. */
export interface DeviceFaultInfo {
  /** Fault kinds that shaped this sample. Empty when the device reported clean. */
  active: DeviceFaultKind[];
  /** Remaining battery (%), when the profile models a battery. */
  battery?: number;
  /** Applied clock offset (ms): sample timestamp minus true emit time. */
  skewMs?: number;
  /**
   * When the device took this sample, as a simulated timestamp (comparable with
   * `ClockState.timeline`). `VehicleDTO.timestamp` is the device's own, real
   * time, which says nothing about the time of day in the simulated world.
   */
  reportedAt?: number;
}

/**
 * Whether a sample is the last one of a device that has gone silent (no uplink,
 * or a flat battery): it says where the vehicle was, not where it is.
 */
export function isSilentDevice(faults: DeviceFaultInfo | undefined): boolean {
  if (!faults) return false;
  return faults.active.includes("signal_loss") || faults.active.includes("battery_dead");
}

/** Per-fault tuning for one simulated device. Every fault group is opt-in. */
export interface DeviceFaultProfile {
  /** The device latches its last fix and keeps reporting it while frozen. */
  frozenGps?: {
    /** Chance per report of entering a frozen window, 0-1. */
    probability: number;
    minDurationMs: number;
    maxDurationMs: number;
  };
  /** The device's clock is wrong, and optionally drifts as it runs. */
  clockSkew?: {
    offsetMs: number;
    /** Extra skew accumulated per minute of device uptime. */
    driftMsPerMinute?: number;
  };
  /** The device retransmits a sample it has already sent. */
  duplicate?: {
    probability: number;
    /** Maximum extra copies emitted alongside the original. */
    maxCopies: number;
  };
  /** The device withholds a sample so a newer one overtakes it on the wire. */
  outOfOrder?: {
    probability: number;
    /** How long the withheld sample is held before it is released. */
    holdMs: number;
  };
  /** The device runs on a battery and goes silent when it dies. */
  battery?: {
    initialPercent: number;
    drainPercentPerHour: number;
    /** Level at or below which the device stops reporting entirely. */
    dieAtPercent: number;
  };
  /** The reported position jumps somewhere it cannot be (bad fix / spoofing). */
  teleport?: {
    probability: number;
    radiusMeters: number;
    /** How long the bogus offset persists. 0 = a single-sample glitch. */
    holdMs: number;
  };
  /**
   * Correlated position error: a first-order Gauss-Markov process per axis, so
   * the fix wanders smoothly around the truth instead of jumping every sample.
   */
  gpsDrift?: {
    /** Steady-state standard deviation of the error, per axis. */
    sigmaMeters: number;
    /** Correlation time. Small = white noise, large = slow wander. */
    tauSeconds: number;
  };
  /**
   * The device's uplink drops samples (poor coverage, tunnel, basement). With
   * store-and-forward the lost samples are buffered and delivered, back-dated,
   * ahead of the first sample that gets through again.
   */
  signal?: {
    /** Chance per report that the sample does not get through, 0-1. 1 = offline. */
    lossProbability: number;
    storeAndForward: boolean;
    /** Cap on buffered samples per device; the oldest are dropped first. Default 500. */
    maxBuffered?: number;
  };
  /**
   * The device's own reporting cadence. Without it the device reports on every
   * simulation tick; with it, only when its period has elapsed.
   */
  reporting?: {
    periodMs: number;
    /** Uniform jitter applied to each period, +/- this many ms. */
    jitterMs?: number;
  };
}

/** The fault layer's whole configuration, as read and written over REST/WS. */
export interface DeviceFaultConfig {
  enabled: boolean;
  /**
   * Seed for the per-device RNG streams. Omitted = unseeded (`Math.random`);
   * every fault type is reproducible only when a seed is set.
   */
  seed?: number;
  /** Applied to every vehicle without an explicit profile. */
  default?: DeviceFaultProfile;
  /** Per-vehicle overrides keyed by vehicle id. Replaces the default outright. */
  vehicles: Record<string, DeviceFaultProfile>;
}

/** Live per-device fault state, for observability. */
export interface DeviceFaultStatus {
  enabled: boolean;
  /** Devices the fault layer currently holds state for. */
  devices: number;
  frozen: number;
  teleporting: number;
  dead: number;
  /** Samples withheld by the out-of-order fault, awaiting release. */
  held: number;
  /** Faulted samples queued for the next adapter push. */
  queued: number;
  /** Samples buffered by store-and-forward while the device's uplink is down. */
  buffered: number;
  /** Devices whose most recent report was lost on the uplink. */
  signalLost: number;
  /** Cumulative per-kind trigger counts since the last fault-layer reset. */
  counts: Record<DeviceFaultKind, number>;
}

/**
 * `GET /faults`: the configuration plus a live status snapshot, so an operator
 * surface can render "what is armed" and "what is happening" from one request.
 */
export interface DeviceFaultState extends DeviceFaultConfig {
  status: DeviceFaultStatus;
}

// ─── Conditions ─────────────────────────────────────────────────────
// A condition is one named, time-bounded situation applied to a set of
// vehicles: "weak signal in the north fleet for 10 minutes", "vehicle 7 parked
// until resumed". Conditions stack: a vehicle under several of them gets all
// of them at once, layered over its base fault profile.

/**
 * Which vehicles a condition applies to. The selectors are a union: a vehicle
 * matching any of them is in. `fraction` then keeps a deterministic share of
 * that set (hashed from the fault seed, the condition's id or, without one, its
 * content, and the vehicle id).
 */
export interface ConditionTarget {
  all?: boolean;
  vehicleIds?: string[];
  fleetIds?: string[];
  vehicleTypes?: VehicleType[];
  /** Keep only this share (0-1] of the matched vehicles. */
  fraction?: number;
}

/** The vehicle holds its position: speed 0, stationary fixes with GPS wander. */
export interface ParkSpec {
  /** Standard deviation of the stationary GPS wander, metres. Default 3; 0 = none. */
  jitterMeters?: number;
}

/** What a client sends to create a condition. */
export interface ConditionSpec {
  /** Caller-chosen id; generated (`c1`, `c2`, ...) when omitted. */
  id?: string;
  label?: string;
  target: ConditionTarget;
  /** Device fault groups this condition arms. Layered over the base profile. */
  faults?: DeviceFaultProfile;
  park?: ParkSpec;
  /** Start this many ms after the condition is created. Default 0. */
  delayMs?: number;
  /** End this many ms after it starts. Omitted = until removed. */
  durationMs?: number;
}

/**
 * `pending`: a boot condition whose clock has not started yet (it starts at
 * its first evaluation, normally the first simulation tick). `scheduled`:
 * anchored, waiting out its `delayMs`. `active`: in force.
 */
export type ConditionState = "pending" | "scheduled" | "active";

/** A condition as the simulator holds it. */
export interface ConditionDTO extends ConditionSpec {
  id: string;
  /** Epoch ms the condition starts. Absent while `pending` (clock not anchored yet). */
  startsAt?: number;
  /** Epoch ms the condition ends. Absent = until removed. */
  endsAt?: number;
  state: ConditionState;
  /**
   * The vehicles the condition holds, resolved by the simulator (selectors,
   * then `fraction`). Set once the clock is anchored (`scheduled` or
   * `active`); absent while `pending`. Re-sent on the `conditions` channel
   * when vehicles come, go or change fleet, never per tick. Not the
   * `target.vehicleIds` selector.
   */
  vehicleIds?: string[];
}

/**
 * Where vehicles enter the map. Matched by specificity: a `vehicleIds` entry
 * beats a `vehicleTypes` entry, which beats an `all` entry. The position is
 * snapped to the nearest road node.
 */
export interface StartPoint {
  vehicleIds?: string[];
  vehicleTypes?: VehicleType[];
  all?: boolean;
  /** [latitude, longitude]. */
  position: Position;
  /** Scatter matched vehicles up to this far from `position` before snapping. */
  spreadMeters?: number;
  /** Initial heading in degrees; picks the road leaving the node closest to it. */
  heading?: number;
  /** First destination. Omitted = a random destination, as without a start point. */
  destination?: Position;
}

/**
 * Vehicle data exported from a data source (adapter) or consumed by the simulator.
 * Known as `DataVehicle` in the simulator and `ExportVehicle` in the adapter.
 */
export interface ExportVehicle {
  id: string;
  name: string;
  position?: Position;
  type?: VehicleType;
  /**
   * Arbitrary source-provided metadata, carried opaquely through the
   * source → simulator → sink round-trip. Sinks may ignore it.
   */
  metadata?: Record<string, unknown>;
}

export interface VehicleUpdate {
  latitude: number;
  longitude: number;
  id: string;
  type?: VehicleType;
  /** Ground speed in km/h, when the source provides it (e.g. the simulator). */
  speed?: number;
  /** Heading / course over ground in degrees, when the source provides it. */
  heading?: number;
  /** Metres above sea level, when the source knows it. */
  altitude?: number;
  /** Reported horizontal accuracy in meters (e.g. GPS HDOP-derived). */
  accuracy?: number;
  /** Device fix timestamp (epoch ms). Distinct from server arrival time. */
  timestamp?: number;
  /** Device connectivity at fix time. */
  connected?: boolean;
  /**
   * Arbitrary source-provided metadata, carried opaquely from the source
   * through the simulator to the sinks. Sinks may ignore it.
   */
  metadata?: Record<string, unknown>;
}

// ─── Fleet ──────────────────────────────────────────────────────────

export interface Fleet {
  id: string;
  name: string;
  color: string;
  source: "local" | "external";
  vehicleIds: string[];
}

// ─── Simulation ─────────────────────────────────────────────────────

export type TimeOfDay = "morning_rush" | "midday" | "evening_rush" | "night";

export interface ClockState {
  currentTime: string; // ISO date string
  speedMultiplier: number;
  hour: number;
  timeOfDay: TimeOfDay;
  /**
   * Simulated timestamp (epoch ms) that only moves forward and stands still
   * while the simulation is stopped. Incident, job and condition times are
   * measured on it; compare them with this, not with the wall clock.
   */
  timeline?: number;
  /** Speed the simulation really runs at: below `speedMultiplier` when the machine cannot keep up. */
  achievedMultiplier?: number;
}

export interface SimulationStatus {
  interval: number;
  running: boolean;
  ready: boolean;
  /** Differs after every start of the simulator, so a client that reconnects can tell a restart from a dropped connection. */
  instanceId?: string;
  /** Resets since the simulator started, for a client that was disconnected during one. */
  resets?: number;
  /** Why no route can be planned. Absent while routing works. */
  routingError?: string;
  clock?: ClockState;
}

export interface RecordingStatus {
  /** Whether a recording is being written. */
  recording: boolean;
  /** Why the last recording had to end. Absent once the next one starts. */
  error?: string;
}

export interface StartOptions {
  minSpeed: number;
  maxSpeed: number;
  speedVariation: number;
  acceleration: number;
  deceleration: number;
  turnThreshold: number;
  heatZoneSpeedFactor: number;
  /** How often (ms) the simulation loop steps and broadcasts vehicle state. */
  updateInterval: number;
  /**
   * How often (ms) vehicle positions are pushed to the adapter and on to
   * downstream sinks. Independent of `updateInterval` so the publish/telemetry
   * rate can be tuned separately from the movement/broadcast rate.
   */
  adapterSyncInterval: number;
  trafficModel?: TrafficModel;
}

// ─── Road Network (shared subset) ──────────────────────────────────

/**
 * How vehicles drive. `simple`: each at its own speed, slowed by a congestion
 * formula, through red lights and each other. `realistic`: they stop at signals,
 * queue and follow each other.
 */
export type TrafficModel = "simple" | "realistic";

export type HighwayType =
  | "motorway"
  | "trunk"
  | "primary"
  | "secondary"
  | "tertiary"
  | "residential"
  | "unclassified"
  | "living_street";

export interface Node {
  id: string;
  coordinates: Position;
  /** Metres above sea level. Absent on a map without heights. */
  altitude?: number;
  connections: Edge[];
  trafficSignal?: boolean; // true when OSM highway=traffic_signals node
  /**
   * Distinct neighbouring nodes (via inbound or outbound edges), stamped at
   * graph build: 1 = dead end, 2 = a bend/continuation, >= 3 = intersection.
   * Drives the turn model (`pathfinding/turns.ts`).
   */
  degree?: number;
}

export interface Edge {
  id: string;
  streetId: string;
  name?: string;
  start: Node;
  end: Node;
  distance: number;
  bearing: number;
  highway: HighwayType;
  maxSpeed: number; // posted limit (km/h), incl. the roundabout reduction
  /**
   * Typical uncongested travel speed (km/h): `maxSpeed` × the highway class's
   * free-flow factor. Used by routing cost and as the vehicle movement cap;
   * consumers fall back to `maxSpeed` when absent.
   */
  freeFlowSpeed?: number;
  surface: string;
  oneway: boolean;
  lanes?: number; // OSM lanes count (default 1)
  capacity?: number; // lanes × 1800 veh/hour (HCM standard)
  /** Lanes as the road is drawn, both directions together, and its width: see roadShape.ts. */
  drawnLanes?: number;
  widthMeters?: number;
  smoothnessFactor?: number; // 0.3–1.0 speed multiplier from OSM smoothness tag
  /**
   * Precomputed expected-value delay (hours) for arriving at `end` via this
   * edge — traffic signal / stop / give-way / crossing / level crossing /
   * point traffic-calming. Additive, non-negative, and applied on top of the
   * edge's base travel time (see `pathfinding/cost.ts` `applyDynamicCost`).
   * Undefined means no control on `end` (equivalent to 0).
   */
  nodeDelayH?: number;
  /** The signal or sign at `end` that faces vehicles arriving on this edge, if any. */
  control?: EdgeControl;
}

export type EdgeControl = "signal" | "stop" | "give_way";

export interface Route {
  edges: Edge[];
  distance: number;
}

// ─── Traffic signals ────────────────────────────────────────────────

/** One traffic signal controller: its fixed-time plan and what it shows now. */
export interface SignalDTO {
  id: string;
  position: Position;
  /** One letter per phase: `G` green, `Y` amber, `R` red. */
  state: string;
  cycleSeconds: number;
  /**
   * Phase `p` is `(timeline / 1000 + offsetSeconds - p.startSeconds) mod cycleSeconds`
   * seconds into its green, `timeline` being `ClockState.timeline`.
   */
  offsetSeconds: number;
  phases: Array<{ startSeconds: number; greenSeconds: number; amberSeconds: number }>;
  approaches: Array<{
    /** The edge whose end is the stop line. */
    edgeId: string;
    /** Index into `phases` and `state`. */
    phase: number;
    /** Vehicles standing in its queue now, and the most so far. */
    queue: number;
    maxQueue: number;
    /** Width of the road at the stop line, for both directions together. */
    roadWidthMeters: number;
  }>;
}

/** `GET /traffic/signals`. */
export interface SignalsDTO {
  model: TrafficModel;
  /** Simulated time (`ClockState.timeline`) of the states. */
  timeline: number;
  /** The side of the road traffic keeps to. */
  driveSide: "left" | "right";
  signals: SignalDTO[];
}

/** `GET /traffic/stats`, and part of the scenario report. */
export interface TrafficStatsDTO {
  model: TrafficModel;
  /** Times a vehicle came to a stand in traffic; reaching a destination is not one. */
  stops: number;
  /** Of these, the ones in the queue of a red signal. */
  signalStops: number;
  /** Seconds lost to red signals, against driving on at the desired speed. */
  signalDelaySeconds: number;
  /** Most vehicles standing in the queue of one stop line. */
  maxQueue: number;
  /** Vehicles standing in signal queues, averaged over time. */
  meanQueued: number;
  /** The stop lines with the longest queues, longest first. */
  longestQueues: Array<{ signalId: string; edgeId: string; maxQueue: number }>;
  /** Vehicles pulled over to break a circular blockage. */
  gridlocksResolved: number;
}

// ─── Routing & Directions ───────────────────────────────────────────

export interface Waypoint {
  position: Position;
  dwellTime?: number;
  label?: string;
  /** Simulated time (epoch ms) the stop opens; its dwell does not start before. */
  notBefore?: number;
}

export interface DirectionResult {
  vehicleId: string;
  status: "ok" | "error";
  error?: string;
  route?: {
    start: Position;
    end: Position;
    distance: number;
  };
  eta?: number;
  snappedTo?: Position;
  /** Index of the waypoint no route was found to. */
  failedWaypoint?: number;
  waypointCount?: number;
  /** One per waypoint; `seconds` is the driving time the leg is priced at. */
  legs?: { start: Position; end: Position; distance: number; seconds: number }[];
}

// ─── POI ────────────────────────────────────────────────────────────

export interface POI {
  id: string;
  name: string | null;
  coordinates: Position;
  type: string;
}

// ─── Incidents ──────────────────────────────────────────────────────

export type IncidentType = "accident" | "closure" | "construction";

export interface IncidentDTO {
  id: string;
  edgeIds: string[];
  type: IncidentType;
  /** 0 to 1, from hardly in the way to the worst of its type. Says nothing about a closure. */
  severity: number;
  /** What is left of the speed on the road; 0 for a closure. */
  speedFactor: number;
  startTime: number;
  /** Simulated ms; null when it lasts until it is removed. */
  duration: number | null;
  /** When it ends by itself; null when it does not. */
  expiresAt: number | null;
  autoClears: boolean;
  position: Position;
}

// ─── Weather (fleetsim-all-1ajn.5) ───────────────────────────────────

/**
 * Dominant weather condition driving the global routing/movement speed
 * factor. `wind` is reported only when no precipitation/fog condition applies
 * but wind alone is strong enough to matter (see `modules/weather/conditions`
 * in the simulator).
 */
export type WeatherCondition = "clear" | "light_rain" | "rain" | "snow" | "ice" | "fog" | "wind";

export interface WeatherDTO {
  condition: WeatherCondition;
  /** Global routing/movement speed multiplier, `(0, 1]`; 1 = no effect. */
  speedFactor: number;
  /** "override": set via `POST /weather`. "live": from the Open-Meteo poll (or the default, clear/1, before the first poll / when disabled). */
  source: "live" | "override";
  /** Epoch ms of the underlying live reading, or null before the first poll. Unaffected by an override. */
  observedAt: number | null;
}

// ─── Analytics ────────────────────────────────────────────────────

export interface VehicleStats {
  distanceTraveled: number; // km, sum of edge lengths traversed
  idleTime: number; // seconds standing still or at waypoint dwell, but not in a queue
  activeTime: number; // seconds under way, held up by traffic or not
  avgSpeed: number; // km/h rolling average
  optimalDistance: number; // km, shortest-path distance for current route
  actualDistance: number; // km, actual distance traveled on current route
  waypointsReached: number; // count of waypoints reached
  lastUpdated: number; // simulated epoch ms
}

export interface AnalyticsSummary {
  totalVehicles: number;
  activeVehicles: number;
  totalDistanceTraveled: number; // km
  avgSpeed: number; // km/h across all vehicles, since the start of the run
  /** km/h right now, mean of the vehicles on their way. Absent in history stored before it existed. */
  currentSpeed?: number;
  totalIdleTime: number; // seconds
  /**
   * Time the finished trips would take on empty roads / time they took, without the stops.
   * Null before the first arrival.
   */
  avgRouteEfficiency: number | null;
  timestamp: number; // simulated epoch ms; in the stored history, real
}

export interface FleetAnalytics {
  fleetId: string;
  vehicleCount: number;
  activeCount: number;
  totalDistance: number;
  avgSpeed: number;
  /** See {@link AnalyticsSummary.currentSpeed}. */
  currentSpeed?: number;
  totalIdleTime: number;
  /** See {@link AnalyticsSummary.avgRouteEfficiency}. */
  routeEfficiency: number | null;
  vehicles: VehicleStats[];
}

export interface AnalyticsSnapshot {
  summary: AnalyticsSummary;
  fleets: FleetAnalytics[];
  timestamp: number;
}

// ─── Geofencing ─────────────────────────────────────────────────────

export type GeoFenceType = "restricted" | "delivery" | "monitoring";

export interface GeoFence {
  id: string;
  name: string;
  type: GeoFenceType;
  /**
   * Array of [longitude, latitude] coordinate pairs forming a closed polygon.
   * Uses GeoJSON coordinate order, unlike Position which is [latitude, longitude].
   */
  polygon: [number, number][];
  color?: string;
  active: boolean;
}

export interface GeoFenceEvent {
  type: "geofence:event";
  fenceId: string;
  fenceName: string;
  vehicleId: string;
  vehicleName: string;
  event: "enter" | "exit";
  /** When the vehicle was at the edge of the zone: simulated time, ISO date string. */
  timestamp: string;
}

// REST CRUD types
export interface CreateGeoFenceRequest {
  name: string;
  type: GeoFenceType;
  polygon: [number, number][];
  color?: string;
}

export interface UpdateGeoFenceRequest {
  name?: string;
  type?: GeoFenceType;
  polygon?: [number, number][];
  color?: string;
  active?: boolean;
}

// ─── Jobs (trip / dispatch lifecycle) ───────────────────────────────

/**
 * A job's position in the dispatch lifecycle.
 *
 * `pending` is the queue: the job exists but no vehicle has been committed to
 * it yet (either none was free, or routing failed and it was re-queued). The
 * three middle states mirror what the vehicle is physically doing, so the map
 * and the panel can never disagree about whether a unit is inbound to the
 * pickup or already carrying the load.
 */
export type JobStatus =
  | "pending"
  | "assigned"
  | "en_route"
  | "on_scene"
  | "transporting"
  | "complete"
  | "cancelled"
  | "failed";

/** Job statuses that no longer move on their own. */
export const TERMINAL_JOB_STATUSES: readonly JobStatus[] = [
  "complete",
  "cancelled",
  "failed",
] as const;

/**
 * How a job picks its vehicle.
 *  - `insertion`: fits the job into the route, idle or already running, where it
 *    costs the least extra driving and lateness. The only built-in strategy that
 *    puts several jobs on one vehicle.
 *  - `external`: the operator's own dispatcher decides (see `GET /dispatch`).
 *  - `nearest`: smallest great-circle distance to the pickup. Cheap, no pathfinding.
 *  - `best_eta`: pathfinds from the closest few candidates and takes the lowest
 *    driving ETA, so a nearby unit behind a closure loses to a farther one on
 *    open road.
 *  - `manual`: the operator named the vehicle; no candidate search runs.
 */
export type JobAssignmentStrategy = "nearest" | "best_eta" | "insertion" | "external" | "manual";

/** One end of a job. `position` is `[latitude, longitude]`, like `Position`. */
export interface JobStop {
  position: Position;
  label?: string;
  /**
   * When the stop may be served, in simulated epoch ms. A vehicle that arrives
   * early waits for `start`; one that arrives after `end` still serves the stop
   * and the delay is recorded in `lateSeconds`.
   */
  window?: { start?: number; end?: number };
  /** Seconds the vehicle spends at the stop once it can be served. */
  serviceSeconds?: number;
  /** Place among the stops its vehicle had ahead when its route was last planned, from 1. */
  sequence?: number;
  /** Simulated epoch ms the vehicle reached the stop. */
  arrivedAt?: number;
  /** Simulated epoch ms the vehicle was done at the stop. */
  departedAt?: number;
  /** Seconds the vehicle waited there for the window to open. */
  waitSeconds?: number;
  /** Seconds after the window's end the vehicle arrived; 0 when on time. */
  lateSeconds?: number;
}

/** A stop of a vehicle's plan. */
export interface PlannedStop {
  jobId: string;
  kind: "pickup" | "dropoff";
}

export interface JobDTO {
  id: string;
  /** Short operator-facing handle, e.g. `JOB-4F2A`. Unique per simulator run. */
  reference: string;
  status: JobStatus;
  pickup: JobStop;
  dropoff: JobStop;
  /** Vehicle capacity the job takes up between pickup and dropoff. Default 1. */
  demand?: number;
  strategy: JobAssignmentStrategy;
  /** The strategy that chose the vehicle; differs from `strategy` after a fallback. */
  dispatchedBy?: JobAssignmentStrategy;
  vehicleId?: string;
  vehicleName?: string;
  /** Epoch ms. */
  createdAt: number;
  assignedAt?: number;
  /** Epoch ms the vehicle reached the pickup. */
  pickedUpAt?: number;
  completedAt?: number;
  /**
   * Seconds from assignment to the arrival at the pickup: the driving time the
   * route is priced at, plus the service and waiting at the stops before it.
   */
  etaToPickupSeconds?: number;
  /** The same to the arrival at the dropoff, the service at the pickup included. */
  etaToDropoffSeconds?: number;
  /** Budget, in seconds from creation to completion, before the job is late. */
  slaSeconds: number;
  /** Epoch ms: `createdAt + slaSeconds * 1000`. */
  slaDeadline: number;
  slaBreached: boolean;
  /** Driving distance (km) of the assigned two-leg route. */
  routeDistanceKm?: number;
  /** Populated when `status === "failed"`. */
  error?: string;
}

/** One end of a job as requested. Windows count in seconds from the job's creation. */
export interface JobStopRequest {
  lat: number;
  lng: number;
  label?: string;
  window?: { startSeconds?: number; endSeconds?: number };
  serviceSeconds?: number;
}

/** Answer of `GET /dispatch`. */
export interface DispatchStatus {
  /** Strategy of jobs that do not name one. */
  strategy: JobAssignmentStrategy;
  /** The operator's own dispatcher, or null when none is configured. */
  external: {
    /** Built-in strategy that steps in when it fails; `none` leaves jobs waiting. */
    fallback: string;
    /** Simulated seconds between routine rounds. */
    intervalSeconds: number;
    rounds: number;
    /** Rounds without a usable answer, by kind. */
    failures: Record<string, number>;
    /** Parts of answers that were refused, by reason. */
    rejections: Record<string, number>;
    fallbackJobs: number;
    /** Jobs without a vehicle because the last plan for them was refused; left out when there are none. */
    refusedJobs?: number;
    lastError?: string;
  } | null;
  /** Running totals over the whole fleet. */
  fleetUse: {
    loadedKm: number;
    emptyKm: number;
    otherKm: number;
    busySeconds: number;
    vehicleSeconds: number;
  };
  vehicles: Array<{
    id: string;
    name: string;
    capacity: number;
    /** Demand on board. */
    load: number;
    /** When it leaves the stop it is serving, simulated epoch ms. */
    busyUntil?: number;
    stops: PlannedStop[];
  }>;
}

/** REST body for `POST /jobs`. */
export interface CreateJobRequest {
  pickup: JobStopRequest;
  dropoff: JobStopRequest;
  /** Vehicle capacity the job takes up. Default 1. */
  demand?: number;
  strategy?: JobAssignmentStrategy;
  /** Required when `strategy` is `manual`. */
  vehicleId?: string;
  slaSeconds?: number;
}

// ─── WebSocket Subscribe Filters ─────────────────────────────────────

/** Geographic bounding box for spatial filtering. */
export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

/**
 * Filter criteria for a WebSocket client's vehicle update subscription.
 * All specified criteria must match (AND logic). Omitted fields are not filtered.
 */
export interface SubscribeFilter {
  /**
   * Only send vehicles assigned to these fleet IDs. Vehicles with no fleetId are excluded.
   * An empty list filters nothing.
   */
  fleetIds?: string[];
  /** Only send vehicles of these types. An empty list filters nothing. */
  vehicleTypes?: VehicleType[];
  /** Only send vehicles whose position is within this bounding box. */
  bbox?: BoundingBox;
  /**
   * Also send the vehicles outside `bbox`, each at a quarter of the rate, or at once when
   * it stops or sets off. For a client that draws the area and lists the whole fleet.
   */
  outside?: boolean;
  /**
   * The id of a vehicle that counts as inside `bbox` wherever it is. For a client whose
   * area moves with the vehicle, and so is always a little behind it.
   */
  follow?: string;
  /** Also send `signals` messages. Not a vehicle filter; off unless asked for. */
  signals?: boolean;
  /**
   * `false` leaves every route's `edges` empty in `direction` and `reset` messages, and
   * `newRoute` out of `vehicle:rerouted`: most of what those messages weigh. Read the
   * routes you need from `GET /directions/:vehicleId`. Not a vehicle filter; on by default.
   */
  routeEdges?: boolean;
}

// ─── Recording & Replay ────────────────────────────────────────────

export interface RecordingMetadata {
  filePath: string;
  startTime: string;
  duration: number;
  eventCount: number;
  fileSize: number;
  vehicleCount: number;
}

export interface ReplayStatus {
  mode: "live" | "replay";
  file?: string;
  progress?: number; // 0-1
  duration?: number; // total recording duration in ms
  currentTime?: number; // current playback position in ms
  speed?: number; // playback speed multiplier
  paused?: boolean;
}

// ─── WebSocket Contract ─────────────────────────────────────────────
// The full simulator -> UI WS message contract lives in ./ws.ts.
export * from "./ws";

// ─── Binary vehicle frames ──────────────────────────────────────────
// The negotiated compact encoding of the `vehicles` message.
export * from "./vehicleFrame";
export * from "./roadShape";

// ─── REST Response Contract ─────────────────────────────────────────
// Shared simulator REST response/request DTOs live in ./rest.ts.
export * from "./rest";
