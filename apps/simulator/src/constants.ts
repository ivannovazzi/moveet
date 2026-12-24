/**
 * Application-wide constants and configuration values
 */

// Heat zone generation defaults
export const HEAT_ZONE_DEFAULTS = {
  /** Default number of heat zones to generate */
  COUNT: 10,
  /** Minimum radius for heat zones (in km) */
  MIN_RADIUS: 0.2,
  /** Maximum radius for heat zones (in km) */
  MAX_RADIUS: 0.5,
  /**
   * Largest radius as a share of the map's shorter side. On a map of a few
   * streets both radii shrink with it, or ten zones would cover all of it.
   */
  MAX_RADIUS_SHARE: 0.05,
  /** Minimum intensity for heat zones (0-1) */
  MIN_INTENSITY: 0.3,
  /** Maximum intensity for heat zones (1-1) */
  MAX_INTENSITY: 1,
  /**
   * Default intensity applied to a manually created zone (POST /heatzones) when
   * the caller supplies none. Single server-side source of truth so the schema
   * default and the route fall back to the same value.
   */
  DEFAULT_INTENSITY: 0.6,
  /**
   * Hard cap on the total number of heat zones held at once. Seeding/generation
   * appends only up to this cap (no error); a single create at the cap is
   * rejected. Keeps the zone list + spatial grid bounded so repeated seeding
   * cannot degrade rendering and point-in-polygon checks.
   */
  MAX_TOTAL: 100,
} as const;

/**
 * Tuning for time-of-day heat-zone intensity scaling (see
 * `HeatZoneManager.applyTimeOfDay`). The curve itself is NOT defined here — it
 * is the traffic demand curve from `utils/trafficProfiles`, reused verbatim so
 * congestion and heat zones can never drift apart.
 */
export const HEAT_ZONE_TIME = {
  /**
   * Highway class the demand curve is sampled with. Generated zones sit on
   * high-connectivity intersections, i.e. arterial junctions, so the profile's
   * `trunk`/`primary` rush-hour ranges are the ones that should apply. Sampling
   * with a class the rush-hour ranges do not cover would silently flatten the
   * curve to 1.0 during rush hour.
   */
  HIGHWAY: "primary",
  /**
   * Floor for a time-scaled intensity. Overnight demand (0.3x) must dim a zone,
   * not erase it — a zone that renders as nothing is indistinguishable from a
   * deleted zone on the map.
   */
  MIN_INTENSITY: 0.05,
  /**
   * Minimum absolute intensity change before a rescale counts as "changed" and
   * triggers a broadcast. Guards against emitting a full zone list for
   * floating-point noise when the hour advances inside the same demand range.
   */
  EPSILON: 0.001,
} as const;

// Vehicle state management
export const VEHICLE_CONSTANTS = {
  /** Maximum number of visited edges to track per vehicle before clearing */
  MAX_VISITED_EDGES: 1000,
} as const;

// WebSocket broadcaster tuning
export const WS_BROADCASTER = {
  /** Backpressure threshold in bytes. Clients with bufferedAmount above this are skipped. */
  BACKPRESSURE_THRESHOLD: 64 * 1024, // 64 KB
  /** Number of consecutive skipped flushes before a slow client is disconnected. */
  MAX_DROPPED_FLUSHES: 50,
  /** Position change (degrees) below which a recording leaves a vehicle out. ~1.1 meters. */
  POSITION_DELTA_THRESHOLD: 0.00001,
  /** Position change (degrees) below which clients are told nothing. ~10 cm, too little to see. */
  STANDING_DELTA_THRESHOLD: 0.000001,
  /** The same for the speed, km/h. */
  SPEED_DELTA_THRESHOLD: 0.5,
  /**
   * A client that also wants vehicles outside its bbox gets each of them every
   * this many flushes: often enough for a list, a quarter of the traffic.
   */
  OUTSIDE_TURNS: 4,
  /** A vehicle that got further than this speed and slack allow was put there, not driven. */
  JUMP_SPEED_MPS: 60,
  JUMP_MIN_METERS: 30,
  /** Default flush interval in milliseconds. */
  DEFAULT_FLUSH_INTERVAL_MS: 100,
} as const;

// Spatial grid shared between HeatZoneManager and RoadNetwork
export const SPATIAL_GRID = {
  /** Grid cell size in degrees (~500 m). Used for spatial indexing in both HeatZoneManager and RoadNetwork. */
  CELL_SIZE: 0.005,
  /**
   * Defense-in-depth cap on how many grid cells a single zone's bounding box may
   * span before it is refused indexing. A pathological polygon (e.g. coordinates
   * in the wrong projection that bypass schema validation) could otherwise span
   * tens of millions of cells and freeze the event loop. 250k cells is ~250 km
   * square, far larger than any realistic heat zone.
   */
  MAX_ZONE_CELLS: 250_000,
} as const;

/**
 * How far a job or dispatch stop on a road cut off from the main part of the map
 * may be moved to a road vehicles can reach. A short walk: further away it would
 * be another place, so the stop is refused instead.
 */
export const MAX_STOP_SNAP_KM = 0.5;

/** How far from the nearest road an incident may be placed (km). */
export const MAX_INCIDENT_SNAP_KM = 0.25;

// Fleet color palette (10 distinct colors for fleet grouping)
export const FLEET_COLORS = [
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#22c55e", // green
  "#14b8a6", // teal
  "#3b82f6", // blue
  "#6366f1", // indigo
  "#a855f7", // purple
  "#ec4899", // pink
  "#78716c", // stone
] as const;

/**
 * User-Agent for requests to third-party OpenStreetMap services (Geofabrik,
 * Nominatim), whose usage policies ask clients to identify themselves.
 */
export const OSM_SERVICES_USER_AGENT =
  "Moveet-Simulator/1 (+https://github.com/ivannovazzi/moveet)";

/** How the file names of recordings written by the historical generator start. */
export const GENERATED_RECORDING_PREFIX = "moveet-generated-";
