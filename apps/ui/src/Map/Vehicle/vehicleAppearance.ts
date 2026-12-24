/**
 * What a vehicle looks like on the map: its colour, its paint, its size at a
 * given zoom. Pure lookups, split from the loop in `VehiclesLayer` that applies
 * them.
 */
import { MESH_REFERENCE_LENGTH_M } from "./vehicleMeshes";
import { resolveMapColor } from "../../lib/mapColor";

export type RGBA = [number, number, number, number];

// Type-specific default colors (used when no fleet color). These reference the
// shared --color-vehicle-* tokens (tokens.css) and are resolved to concrete
// values at runtime via resolveCSSColor() so the atlas is keyed by a stable,
// concrete color regardless of where the color came from.
export const VEHICLE_TYPE_COLORS: Record<string, string> = {
  car: "var(--color-vehicle-car)",
  truck: "var(--color-vehicle-truck)",
  motorcycle: "var(--color-vehicle-motorcycle)",
  ambulance: "var(--color-vehicle-ambulance)",
  bus: "var(--color-vehicle-bus)",
};

// Fallback used when a CSS variable can't be resolved (e.g. jsdom in tests).
const DEFAULT_FILL = "#dcdcdc";

/**
 * Resolve a CSS variable reference like "var(--color-vehicle-fill)" to its
 * computed value, or return the input unchanged if it's already a plain color.
 * Results are cached to avoid getComputedStyle on every frame.
 */
const cssColorCache = new Map<string, string>();
export function resolveCSSColor(color: string): string {
  if (!color.startsWith("var(")) return color;
  const cached = cssColorCache.get(color);
  if (cached) return cached;
  const match = color.match(/^var\(([^)]+)\)$/);
  if (!match) return DEFAULT_FILL;
  const value = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim();
  const resolved = value || DEFAULT_FILL;
  cssColorCache.set(color, resolved);
  return resolved;
}

/** Resolved default (no-fleet) color per vehicle type. Static, computed once. */
const DEFAULT_TYPE_COLORS: Record<string, string> = Object.fromEntries(
  Object.entries(VEHICLE_TYPE_COLORS).map(([type, color]) => [type, resolveCSSColor(color)])
);

export function defaultColorForType(vehicleType: string): string {
  return DEFAULT_TYPE_COLORS[vehicleType] ?? DEFAULT_FILL;
}

/**
 * Zoom-dependent vehicle sizing. Vehicles grow when zooming in and shrink
 * when zooming out, but at a reduced rate (exponent < 1) so they remain
 * visible at overview zoom levels instead of becoming sub-pixel.
 *
 * BASE_SIZE_PX is the icon size at REFERENCE_ZOOM, chosen to match the
 * on-screen footprint of the previous geographic polygon shapes (which grew
 * on screen at rate 2^((zoom - 16) * 0.4), geographic scaling 2^(zoom - 16)
 * damped by the old 0.6 shrink exponent).
 */
const REFERENCE_ZOOM = 16;
const SIZE_ZOOM_EXPONENT = 0.4;
const BASE_SIZE_PX = 24;
/** The body covers about a third of this across and three quarters along. */
export const MIN_SIZE_PX = 14;
const MAX_SIZE_PX = 72;

// Idle vs. moving tint — below this speed a vehicle reads as stopped rather
// than just moving slowly, so it's dimmed to visually separate it from
// actively-moving traffic without a new status enum.
export const IDLE_SPEED_KMH = 1;
export const IDLE_ICON_ALPHA = 166; // 0.65 * 255
export const MOVING_ICON_ALPHA = 255;

/**
 * Web Mercator ground resolution at zoom 0, metres per pixel. deck.gl counts
 * zoom in 512 px tiles, so this is half the figure for the usual 256 px ones.
 */
export const METERS_PER_PIXEL_AT_Z0 = 78271.51696;

/**
 * Smallest a vehicle is allowed to get on screen, in pixels.
 *
 * Below this the models stop being shapes and start being specks, so the floor
 * takes over from true scale. See `meshSizeScaleForZoom`.
 */
export const MIN_MESH_PX = 14;

/**
 * How much to scale the models by, given the camera.
 *
 * `SimpleMeshLayer` measures its geometry in metres on the ground and the
 * models are authored at life size, so **1 is true scale** and that is what
 * this returns wherever it can. An earlier pass instead scaled them to match
 * the sprite's pixel footprint, which made a car about 57 metres long at zoom
 * 16 — most of the width of a city block, and the reason the fleet looked
 * enormous against the street grid.
 *
 * True scale alone does not work at every zoom: a 4.4m car is under four pixels
 * at zoom 16, too small to make out. So the return is clamped to a floor of
 * `MIN_MESH_PX` on screen. The two regimes meet at about zoom 18, where a
 * real car finally covers 14 pixels; from there in, the scale is honest, and
 * further out vehicles hold at a legible minimum instead of vanishing.
 *
 * Takes the ground resolution from `metersPerPixelAt`, which folds in the
 * latitude (Web Mercator's metres-per-pixel depends on it) for one cosine per
 * publish.
 */
export function meshSizeScaleForZoom(metersPerPixel: number): number {
  const floor = (MIN_MESH_PX * metersPerPixel) / MESH_REFERENCE_LENGTH_M;
  return Math.max(1, floor);
}

/** Web Mercator ground resolution at `latitude`, metres per screen pixel. */
export function metersPerPixelAt(zoom: number, latitude: number): number {
  return (METERS_PER_PIXEL_AT_Z0 * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;
}

/**
 * On-screen length of a reference vehicle mesh, in pixels: true scale, or the
 * `MIN_MESH_PX` floor where true scale would be smaller. Same two regimes as
 * `meshSizeScaleForZoom`, read back in pixels for the selection ring.
 */
export function meshPxForZoom(metersPerPixel: number): number {
  return Math.max(MIN_MESH_PX, MESH_REFERENCE_LENGTH_M / metersPerPixel);
}

/**
 * How far a near-idle vehicle's mesh colour is pulled towards black.
 *
 * Sprites signal idle by dropping alpha, which a mesh cannot borrow: a
 * semi-transparent solid still writes depth, so its own far faces blend over
 * its near ones in whatever order the index buffer happens to be in, and the
 * vehicle turns inside out. Meshes stay fully opaque and dim instead.
 */
const IDLE_MESH_DIM = 0.74;

/**
 * The neutral paints a vehicle can be finished in.
 *
 * Real traffic is overwhelmingly white, silver and grey, and a street where
 * every car is the same shade of one colour reads as a diagram rather than as
 * traffic. Each vehicle picks one of these deterministically from its id, so a
 * fleet varies without flickering: the same vehicle is the same colour on every
 * frame, across reconnects, and in every session.
 *
 * All four are neutral by construction, so the fleet hue mixed in on top is
 * still the only thing that carries meaning.
 */
export const MESH_PAINTS: ReadonlyArray<readonly [number, number, number]> = [
  [236, 238, 241], // white
  [196, 200, 206], // silver
  [142, 148, 158], // grey
  [92, 97, 106], // graphite
];

/**
 * Pick a vehicle's paint from its id — an FNV-1a hash, folded to the palette.
 *
 * Computed when a vehicle's mesh colour is, which is once per change of colour
 * or idle state and not per frame.
 */
export function paintForId(id: string): readonly [number, number, number] {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return MESH_PAINTS[(hash >>> 0) % MESH_PAINTS.length];
}

/**
 * How far towards the chosen paint the fleet colour is pulled.
 *
 * A vehicle rendered in a saturated fleet colour reads as a marker shaped like
 * a car, not as a car. A lit 3D body also needs far less colour than a flat
 * sprite does to stay distinguishable. What is left of the hue is enough to
 * tell two fleets apart side by side, while the fleet colour stays at full
 * strength everywhere it actually carries meaning: the sprites, the legend and
 * the selection ring.
 */
const MESH_PAINT_MIX = 0.72;

/**
 * Intern the [r,g,b,a] tuple a mesh instance is coloured with.
 *
 * The sprite atlas bakes the vehicle colour into the texture, so the IconLayer
 * only ever tints white. A mesh has no colour of its own, so the fleet colour
 * has to arrive through `getColor`.
 *
 * `resolveMapColor` does the parsing, via a 1x1 canvas, because the colour
 * arriving here is whatever `tokens.css` holds and those tokens are `oklch()`.
 * The atlas's own `parseColor` only understands hex and `rgb()`: handed
 * `oklch(0.62 0.15 250)` it pulls out the three numbers and reads them as RGB,
 * yielding [1, 0, 250]. That turned every vehicle type into the same saturated
 * blue, since the third oklch component is a hue angle.
 *
 * `resolveMapColor` is documented as too slow for a per-frame path, which is
 * exactly why this map exists: the key space is (fleet colours x 2 idle
 * states), so a miss happens once per colour and every vehicle afterwards
 * holds a shared reference.
 */
const meshColorCache = new Map<string, RGBA>();
export function meshColorFor(
  color: string,
  idle: boolean,
  paint: readonly [number, number, number]
): RGBA {
  const key = `${color}|${paint[0]}|${idle ? 1 : 0}`;
  const cached = meshColorCache.get(key);
  if (cached) return cached;
  const [r, g, b] = resolveMapColor(color);
  const dim = idle ? IDLE_MESH_DIM : 1;
  const mix = (channel: number, neutral: number) =>
    Math.round((neutral * MESH_PAINT_MIX + channel * (1 - MESH_PAINT_MIX)) * dim);
  const value: RGBA = [mix(r, paint[0]), mix(g, paint[1]), mix(b, paint[2]), 255];
  meshColorCache.set(key, value);
  return value;
}

export function iconSizeForZoom(zoom: number): number {
  const size = BASE_SIZE_PX * 2 ** ((zoom - REFERENCE_ZOOM) * SIZE_ZOOM_EXPONENT);
  return Math.min(Math.max(size, MIN_SIZE_PX), MAX_SIZE_PX);
}
