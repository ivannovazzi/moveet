/**
 * Shared logic for the vehicle **density (aggregation) view**.
 *
 * At the simulator's 1000+ vehicle target a city-wide view of individual
 * sprites is unreadable no matter how good the frame rate is: icons overlap,
 * headings are meaningless at 3 px, and the eye can't count. Below a zoom
 * threshold the map therefore swaps the `IconLayer` of sprites for a
 * `HexagonLayer` of binned counts.
 *
 * This module holds the parts that both sides of that swap need — the switch
 * predicate (`shouldAggregate`) and the bin geometry/colour — so
 * `VehiclesLayer` (which evaluates it inside its RAF loop) and
 * `VehicleDensityLayer` (which evaluates it on React renders) can never
 * disagree about what "density mode is engaged" means.
 */
import { resolveMapColor } from "@/lib/mapColor";
import type { Crowding } from "./crowding";
import { METERS_PER_PIXEL_AT_Z0 } from "./vehicleAppearance";

/**
 * Zoom at (and above) which vehicles are always drawn one by one: single streets
 * fill the screen there, and bins over them would say less than the vehicles do.
 *
 * Boundary is exclusive on the aggregate side: `zoom < 15` aggregates,
 * `zoom >= 15` draws sprites. It has to lie above the zoom a small network is
 * fitted at (about 14 for the bundled demo map), or asking for the density view
 * there does nothing.
 */
export const DENSITY_ZOOM_THRESHOLD = 15;

/**
 * Fleet size below which sprites stay legible even zoomed right out, so
 * aggregating would only hide information. Inclusive: exactly this many
 * vehicles aggregates.
 */
export const DENSITY_MIN_VEHICLES = 200;

/** Target on-screen hexagon radius, in pixels, at any zoom. */
const HEX_TARGET_PX = 36;

/** Clamp so a degenerate/extreme zoom can't produce a useless bin size. */
const MIN_HEX_RADIUS_M = 100;
const MAX_HEX_RADIUS_M = 20000;

export interface DensitySwitchInput {
  /** The user's explicit "Density" visibility toggle. */
  enabled: boolean;
  zoom: number;
  vehicleCount: number;
}

/**
 * The single switch condition. Aggregate only when the user opted in AND the
 * view is zoomed out past the readability threshold AND there are actually
 * enough vehicles for a density plot to say something a sprite field doesn't.
 */
export function shouldAggregate({ enabled, zoom, vehicleCount }: DensitySwitchInput): boolean {
  if (!enabled) return false;
  if (!Number.isFinite(zoom)) return false;
  return zoom < DENSITY_ZOOM_THRESHOLD && vehicleCount >= DENSITY_MIN_VEHICLES;
}

/**
 * The thresholds for the density view coming on by itself, when the user has
 * not touched its key. A view nobody asked for should only replace the sprites
 * where they are plainly past reading, which is when they cover each other on
 * screen (see `measureCrowding`). The least number of vehicles is there for a
 * full depot on an otherwise readable map.
 *
 * Leaving takes a clear step back over the line in every direction, so neither
 * a wheel tick at the edge nor a fleet that breathes around the count flips the
 * picture back and forth.
 */
export const AUTO_DENSITY_ENTER_ZOOM = 14.5;
export const AUTO_DENSITY_LEAVE_ZOOM = DENSITY_ZOOM_THRESHOLD;
export const AUTO_DENSITY_ENTER_VEHICLES = 1000;
export const AUTO_DENSITY_LEAVE_VEHICLES = 800;
export const AUTO_DENSITY_ENTER_PER_SPOT = 4;
export const AUTO_DENSITY_LEAVE_PER_SPOT = 3;

/** Whether the density view should be on by itself, given whether it is now. */
export function nextAutoDensity(
  on: boolean,
  zoom: number,
  { vehicles, perSpot }: Crowding
): boolean {
  if (!Number.isFinite(zoom)) return on;
  return on
    ? zoom < AUTO_DENSITY_LEAVE_ZOOM &&
        vehicles >= AUTO_DENSITY_LEAVE_VEHICLES &&
        perSpot >= AUTO_DENSITY_LEAVE_PER_SPOT
    : zoom < AUTO_DENSITY_ENTER_ZOOM &&
        vehicles >= AUTO_DENSITY_ENTER_VEHICLES &&
        perSpot >= AUTO_DENSITY_ENTER_PER_SPOT;
}

/**
 * Hexagon radius in metres that keeps bins at a roughly constant on-screen
 * size as the user zooms.
 *
 * Zoom is bucketed to half-steps first: `HexagonLayer` re-runs its whole
 * binning pass whenever `radius` changes, and a continuously-varying radius
 * would re-aggregate on every wheel tick. Half-steps cap the on-screen size
 * drift at ~41 % while reducing re-aggregation to a handful of discrete jumps.
 */
export function hexRadiusMetersForZoom(zoom: number): number {
  const bucket = Math.round((Number.isFinite(zoom) ? zoom : 0) * 2) / 2;
  const metersPerPixel = METERS_PER_PIXEL_AT_Z0 / 2 ** bucket;
  const radius = Math.round(HEX_TARGET_PX * metersPerPixel);
  return Math.min(Math.max(radius, MIN_HEX_RADIUS_M), MAX_HEX_RADIUS_M);
}

export type RGBAColor = [number, number, number, number];

/** Number of steps in the sequential ramp (deck.gl's default range length). */
const RAMP_STEPS = 6;

let cachedRamp: RGBAColor[] | null = null;

/**
 * Sequential, single-hue colour ramp for bin counts, derived from the
 * `--color-overlay-density` token in `styles/tokens.css` (already the
 * project's designated "vehicle density metric" hue).
 *
 * Single hue on purpose: a rainbow or two-hue ramp reads as *categorical* or
 * *diverging*, and bin counts are neither. Low counts sit dark and mostly
 * transparent so sparse bins stay out of the way; high counts converge on the
 * full-strength token colour.
 *
 * Cached because the theme is dark-only and the token never changes at
 * runtime — and because `resolveMapColor` touches `getComputedStyle`.
 */
export function densityColorRange(): RGBAColor[] {
  if (cachedRamp) return cachedRamp;
  const [r, g, b] = resolveMapColor("var(--color-overlay-density)");
  const ramp: RGBAColor[] = [];
  for (let i = 0; i < RAMP_STEPS; i++) {
    const t = i / (RAMP_STEPS - 1);
    const scale = 0.5 + 0.5 * t; // darker at low density, full token at the top
    ramp.push([
      Math.round(r * scale),
      Math.round(g * scale),
      Math.round(b * scale),
      Math.round(70 + 165 * t),
    ]);
  }
  cachedRamp = ramp;
  return ramp;
}

/** Test seam — drops the memoized ramp so a restyled token can be re-read. */
export function resetDensityColorRange(): void {
  cachedRamp = null;
}
