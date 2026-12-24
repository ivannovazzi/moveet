import type { StartOptions } from "@/types";

/** Default start options for the simulation */
export const DEFAULT_START_OPTIONS: StartOptions = {
  minSpeed: 10,
  maxSpeed: 50,
  acceleration: 5,
  deceleration: 7,
  turnThreshold: 30,
  // Matches the simulator's UPDATE_INTERVAL default (500ms) and stays within
  // the SpeedPanel slider range [50, 2000]. The previous 10000ms was both
  // out of slider range and, if posted before getOptions() resolves, drove a
  // 10s server tick, and vehicles drawn as far behind.
  updateInterval: 500,
  adapterSyncInterval: 1000,
  speedVariation: 0.1,
  heatZoneSpeedFactor: 0.5,
};

// Vehicle rendering constants (used in VehiclesLayer canvas renderer)
export const VEHICLE_RENDER = {
  /** Radius of the selection ring drawn around a selected vehicle (in shape-scale units). */
  SELECTION_RING_RADIUS: 6,
  /** Hit-test radius for click detection on vehicles (in shape-scale units). */
  HIT_TEST_RADIUS: 8,
  /** Stroke width for regular vehicle outlines. */
  STROKE_WIDTH: 0.5,
  /** Stroke width for glow effects on hovered/selected vehicles. */
  GLOW_STROKE_WIDTH: 0.8,
  /** Stroke width for the selection ring. Multiplied by shape scale. */
  SELECTION_RING_STROKE_WIDTH: 0.4,
  /** Shadow blur radius for glow on hovered vehicles. */
  HOVER_GLOW_RADIUS: 3,
  /** Shadow blur radius for glow on selected vehicles. */
  SELECTED_GLOW_RADIUS: 4,
} as const;

// Telling a drive from a leap, for updates that do not say (a replay's do not)
export const VEHICLE_INTERPOLATION = {
  /**
   * A position delta is treated as a teleport (and snapped, not animated) when
   * it exceeds `speed × elapsed × TELEPORT_FACTOR + TELEPORT_MIN_FLOOR_M` meters.
   * Catches bulk reset, WS reconnect resync, and dispatch-driven repositioning
   * without needing an explicit lifecycle signal.
   */
  TELEPORT_FACTOR: 3,
  /** Minimum teleport threshold — ensures stopped vehicles (speed≈0) still accept
   *  small real-world repositions without snapping. */
  TELEPORT_MIN_FLOOR_M: 50,
} as const;

/**
 * Whether a position update is a leap to be shown as one: further than the
 * vehicle can plausibly have driven in the time (a seek, a reposition).
 */
export function shouldSnapPosition(params: {
  elapsedMs: number;
  distanceM: number;
  speedMps: number;
}): boolean {
  const { elapsedMs, distanceM, speedMps } = params;
  const maxPlausibleM =
    speedMps * (elapsedMs / 1000) * VEHICLE_INTERPOLATION.TELEPORT_FACTOR +
    VEHICLE_INTERPOLATION.TELEPORT_MIN_FLOOR_M;
  return distanceM > maxPlausibleM;
}

// Heat layer contour density viewport
export const HEAT_LAYER = {
  /** Viewport width for the contour density generator. */
  VIEWPORT_WIDTH: 1300,
  /** Viewport height for the contour density generator. */
  VIEWPORT_HEIGHT: 1000,
} as const;
