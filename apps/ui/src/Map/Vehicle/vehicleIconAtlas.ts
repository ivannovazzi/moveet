/**
 * Vehicle icon atlas — renders detailed top-down vehicle sprites (car, truck,
 * bus, motorcycle, ambulance) to an offscreen canvas so deck.gl's IconLayer
 * can instance them on the GPU, replacing the old flat polygon shapes.
 *
 * Unlike the static POI atlas, vehicle sprites are tinted by fleet color, so
 * the atlas is built dynamically: each (type, color) combination gets its own
 * cell, added lazily as combinations appear in the data stream.
 */

import { resolveMapColor } from "@/lib/mapColor";
import { VEHICLE_TYPES } from "./vehicleTypes";

/** Atlas cell size in device pixels. Sprites are drawn at 128px and scaled
 * down by deck.gl, which keeps edges crisp at typical 16–40px display sizes. */
const CELL = 128;
/** Max cells per atlas row before wrapping to a new row. */
const COLS = 8;

export type IconMappingEntry = {
  x: number;
  y: number;
  width: number;
  height: number;
  mask: boolean;
};

// ─── Color helpers ──────────────────────────────────────────────────

/** Parse a CSS color string to an [r, g, b] triple. */
export function parseColor(color: string): [number, number, number] {
  const c = color.trim();
  if (c.startsWith("#")) {
    const h = c.slice(1);
    const full = h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h;
    const n = parseInt(full, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  if (c.startsWith("rgb")) {
    const nums = c.match(/[\d.]+/g);
    if (nums && nums.length >= 3) {
      return [Math.round(+nums[0]), Math.round(+nums[1]), Math.round(+nums[2])];
    }
  }
  // The tokens are oklch(): the browser has to convert those.
  if (c.includes("(")) {
    const [r, g, b] = resolveMapColor(c);
    return [r, g, b];
  }
  return [220, 220, 220];
}

/**
 * Shade a color: amt in [-1, 1] mixes toward black (negative) or white
 * (positive). Returns an rgb() string usable as a canvas fillStyle.
 */
export function shade(color: string, amt: number): string {
  const [r, g, b] = parseColor(color);
  const target = amt < 0 ? 0 : 255;
  const t = Math.abs(amt);
  const mix = (ch: number) => Math.round(ch + (target - ch) * t);
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
}

// ─── Sprite drawing ─────────────────────────────────────────────────
// Every sprite points "up" (north), centred in its cell, and is as long as
// SPRITE_CELL_SHARE of it whatever its type: the layer sizes each vehicle by its
// true length. The widths are a little more than true, so that a bus seen at 25
// pixels is still a bus and not a line.

/** How much of its cell a vehicle's length takes, and a dot's width. */
export const SPRITE_CELL_SHARE = 108 / 128;
export const DOT_CELL_SHARE = 92 / 128;
/** The dark edge of a dot, half of it outside the shape. */
export const DOT_OUTLINE_WIDTH = 28;

const DOT_SPRITES: Record<string, string> = Object.fromEntries(
  VEHICLE_TYPES.map(({ type }) => [type, `dot-${type}`])
);
/** The sprite that is the dot of a vehicle type. */
export const dotSprite = (type: string) => DOT_SPRITES[type] ?? DOT_SPRITES.car;

const TOP = 10;
const BOTTOM = CELL - TOP;
const MIDDLE = CELL / 2;

/** Sets a vehicle off against whatever it stands on: road, traffic colour, building. */
const OUTLINE = "rgba(9, 11, 16, 0.9)";
const OUTLINE_WIDTH = 7;
const GLASS = "rgba(22, 28, 38, 0.88)";
const LAMP = "rgba(255, 248, 224, 0.95)";
const PALE = "#eceef1";
// No red on any of them, tail lamps included: at this size it would read as a
// slow stretch of the road underneath.

type Corners = number | number[];

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: Corners) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** The outline of a body and its paint, lit from one side. */
function body(
  ctx: CanvasRenderingContext2D,
  color: string,
  [x, y, w, h]: [number, number, number, number],
  r: Corners
) {
  rr(ctx, x, y, w, h, r);
  ctx.lineJoin = "round";
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = OUTLINE_WIDTH;
  ctx.stroke();
  const sheen = ctx.createLinearGradient(x, 0, x + w, 0);
  sheen.addColorStop(0, shade(color, 0.16));
  sheen.addColorStop(0.55, color);
  sheen.addColorStop(1, shade(color, -0.2));
  ctx.fillStyle = sheen;
  ctx.fill();
}

function patch(
  ctx: CanvasRenderingContext2D,
  color: string,
  x: number,
  y: number,
  w: number,
  h: number,
  r: Corners = 3
) {
  rr(ctx, x, y, w, h, r);
  ctx.fillStyle = color;
  ctx.fill();
}

/** The same patch on both sides of the middle line. */
function pair(
  ctx: CanvasRenderingContext2D,
  color: string,
  fromMiddle: number,
  y: number,
  w: number,
  h: number,
  r: Corners = 2
) {
  patch(ctx, color, MIDDLE - fromMiddle - w, y, w, h, r);
  patch(ctx, color, MIDDLE + fromMiddle, y, w, h, r);
}

function drawCar(ctx: CanvasRenderingContext2D, color: string) {
  body(ctx, color, [40, TOP, 48, BOTTOM - TOP], [18, 18, 13, 13]);
  pair(ctx, LAMP, 11, TOP + 3, 10, 6);
  // Windscreen, roof, rear window.
  patch(ctx, GLASS, 45, 38, 38, 18, [11, 11, 4, 4]);
  patch(ctx, shade(color, 0.22), 47, 57, 34, 29, 5);
  patch(ctx, GLASS, 47, 88, 34, 12, [4, 4, 9, 9]);
}

function drawTruck(ctx: CanvasRenderingContext2D, color: string) {
  // The cab in its colour, and a pale load behind it that says "truck".
  body(ctx, color, [43, TOP, 42, 30], [9, 9, 3, 3]);
  patch(ctx, GLASS, 47, TOP + 6, 34, 9, [5, 5, 2, 2]);
  pair(ctx, LAMP, 11, TOP + 1, 8, 4);
  body(ctx, shade(color, 0.72), [41, 43, 46, BOTTOM - 43], 4);
  ctx.fillStyle = "rgba(9, 11, 16, 0.16)";
  for (const y of [61, 79, 97]) ctx.fillRect(43, y, 42, 2.5);
}

function drawBus(ctx: CanvasRenderingContext2D, color: string) {
  body(ctx, color, [47, TOP, 34, BOTTOM - TOP], [8, 8, 5, 5]);
  patch(ctx, GLASS, 50, TOP + 4, 28, 9, [5, 5, 2, 2]);
  patch(ctx, shade(color, 0.3), 54, 32, 20, 70, 4);
  patch(ctx, "rgba(9, 11, 16, 0.28)", 57, 42, 14, 13, 2);
  patch(ctx, "rgba(9, 11, 16, 0.28)", 57, 78, 14, 13, 2);
}

function drawMotorcycle(ctx: CanvasRenderingContext2D, color: string) {
  // Longer than wide by a lot: the wheels in line, the rider across them.
  body(ctx, "#2b2f37", [56, TOP, 16, BOTTOM - TOP], 8);
  body(ctx, color, [51, 34, 26, 52], 13);
  patch(ctx, "#2b2f37", 37, 32, 54, 8, 4);
  body(ctx, "#333842", [43, 56, 42, 24], 12);
  ctx.beginPath();
  ctx.arc(MIDDLE, 63, 13, 0, Math.PI * 2);
  ctx.fillStyle = shade(color, 0.25);
  ctx.fill();
}

function drawAmbulance(ctx: CanvasRenderingContext2D, color: string) {
  body(ctx, PALE, [41, TOP, 46, BOTTOM - TOP], [13, 13, 5, 5]);
  // The bonnet and a band along both sides carry the colour.
  patch(ctx, color, 43, TOP + 2, 42, 14, [11, 11, 2, 2]);
  pair(ctx, color, 17, 46, 6, BOTTOM - 50, 2);
  patch(ctx, GLASS, 46, 27, 36, 12, [6, 6, 3, 3]);
  patch(ctx, "#4c8dff", 48, 41, 14, 6, 2);
  patch(ctx, "#4c8dff", 66, 41, 14, 6, 2);
  // The cross, large enough to survive at 16 pixels.
  patch(ctx, color, 59, 60, 10, 42, 1);
  patch(ctx, color, 49, 75, 30, 12, 1);
}

function drawDot(ctx: CanvasRenderingContext2D, color: string, outline: string) {
  const shape = new Path2D(outline);
  ctx.translate(MIDDLE, MIDDLE);
  ctx.lineJoin = "round";
  ctx.strokeStyle = OUTLINE;
  ctx.lineWidth = DOT_OUTLINE_WIDTH;
  ctx.stroke(shape);
  ctx.fillStyle = color;
  ctx.fill(shape);
}

type SpriteDrawFn = (ctx: CanvasRenderingContext2D, color: string) => void;

const SPRITES: Record<string, SpriteDrawFn> = {
  car: drawCar,
  truck: drawTruck,
  motorcycle: drawMotorcycle,
  ambulance: drawAmbulance,
  bus: drawBus,
  ...Object.fromEntries(
    VEHICLE_TYPES.map(({ type, dot }): [string, SpriteDrawFn] => [
      dotSprite(type),
      (ctx, color) => drawDot(ctx, color, dot),
    ])
  ),
};

// ─── Dynamic atlas ──────────────────────────────────────────────────

export interface VehicleAtlas {
  iconAtlas: string;
  iconMapping: Record<string, IconMappingEntry>;
}

/**
 * Lazily growing (type, color) → sprite atlas. register() is called from the
 * render loop for every visible vehicle; it is O(1) for known combinations.
 * When new combinations appear, the caller checks isDirty and rebuilds.
 */
export class VehicleIconAtlasManager {
  private combos = new Map<string, { type: string; color: string }>();
  private dirty = false;

  /** Register a combination and return its atlas key. */
  register(type: string, color: string): string {
    const spriteType = type in SPRITES ? type : "car";
    const key = `${spriteType}|${color}`;
    if (!this.combos.has(key)) {
      this.combos.set(key, { type: spriteType, color });
      this.dirty = true;
    }
    return key;
  }

  get isDirty(): boolean {
    return this.dirty;
  }

  /** Render all registered combinations to a fresh atlas. Clears the dirty flag. */
  build(): VehicleAtlas {
    this.dirty = false;
    const keys = [...this.combos.keys()];
    const cols = Math.min(Math.max(keys.length, 1), COLS);
    const rows = Math.max(Math.ceil(keys.length / COLS), 1);

    const canvas = document.createElement("canvas");
    canvas.width = cols * CELL;
    canvas.height = rows * CELL;
    const ctx = canvas.getContext("2d");

    const iconMapping: Record<string, IconMappingEntry> = {};
    keys.forEach((key, i) => {
      const x = (i % COLS) * CELL;
      const y = Math.floor(i / COLS) * CELL;
      iconMapping[key] = { x, y, width: CELL, height: CELL, mask: false };
      if (ctx) {
        const { type, color } = this.combos.get(key)!;
        ctx.save();
        ctx.translate(x, y);
        SPRITES[type](ctx, color);
        ctx.restore();
      }
    });

    // ctx is null in environments without canvas 2D (jsdom tests)
    return { iconAtlas: ctx ? canvas.toDataURL() : "", iconMapping };
  }
}
