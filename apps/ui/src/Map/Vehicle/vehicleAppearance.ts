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
 * How long a car is drawn when its true length is too short to see, in pixels,
 * by zoom. Rising gently, so that vehicles still grow on the way in; where a
 * real car covers more than this (from about zoom 18 on) true scale takes over.
 */
const MIN_CAR_PX: readonly (readonly [zoom: number, px: number])[] = [
  [13, 11],
  [16, 15],
];

/** Dots, further out than the shape of a vehicle can be made out. */
export const DOT_PX = 7;

function minCarPx(zoom: number): number {
  const [[z0, px0], [z1, px1]] = MIN_CAR_PX;
  const t = Math.min(1, Math.max(0, (zoom - z0) / (z1 - z0)));
  return px0 + (px1 - px0) * t;
}

/**
 * How many times its true size a vehicle of `length` metres is drawn: 1 where
 * that can be seen, more further out.
 *
 * The enlargement is smaller for longer vehicles, by the square root of their
 * length. A bus at the scale that makes a car visible would cover a city block;
 * this keeps it clearly longer than a car and no more than that. The same
 * number sizes the sprites and the models, so one takes over from the other
 * without a jump.
 */
export function vehicleScale(length: number, zoom: number, metersPerPixel: number): number {
  const minPx = minCarPx(zoom) * Math.sqrt(length / MESH_REFERENCE_LENGTH_M);
  return Math.max(1, (minPx * metersPerPixel) / length);
}

/** Web Mercator ground resolution at `latitude`, metres per screen pixel. */
export function metersPerPixelAt(zoom: number, latitude: number): number {
  return (METERS_PER_PIXEL_AT_Z0 * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;
}

/** On-screen length of a car at `zoom`, in pixels. */
export function carPxForZoom(zoom: number, metersPerPixel: number): number {
  return Math.max(minCarPx(zoom), MESH_REFERENCE_LENGTH_M / metersPerPixel);
}

/**
 * How far a near-idle vehicle's mesh colour is pulled towards black.
 *
 * Sprites signal idle by dropping alpha, which a mesh cannot borrow: a
 * semi-transparent solid still writes depth, so its own far faces blend over
 * its near ones in whatever order the index buffer happens to be in, and the
 * vehicle turns inside out. Meshes stay fully opaque and dim a little instead,
 * with their brake lamps on.
 */
const IDLE_MESH_DIM = 0.86;
/** Marks a standing vehicle for the shader, which lights its brake lamps. Drawn opaque. */
const IDLE_MESH_ALPHA = 254;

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
 * a car, not as a car, and a white one is what most cars are. But the colour is
 * also how a type or a fleet is found again after the change from sprites, so
 * it keeps the larger part.
 */
const MESH_PAINT_MIX = 0.4;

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
  const value: RGBA = [
    mix(r, paint[0]),
    mix(g, paint[1]),
    mix(b, paint[2]),
    idle ? IDLE_MESH_ALPHA : 255,
  ];
  meshColorCache.set(key, value);
  return value;
}
