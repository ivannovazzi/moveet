/**
 * The dots on the open map: a square grid in Web Mercator, so that it pans,
 * turns and tilts with everything else on the ground.
 *
 * Its pitch is a power of two of the world, which on screen is anything between
 * one and two times `MIN_GAP_PX`. The grid is therefore drawn as two: the coarse
 * one, always there, and the dots halfway between, which come up as the camera
 * goes in. By the time the next level takes over they are as strong as the rest,
 * so no zoom step is seen.
 */

/** The least there is between two dots on screen, in CSS pixels. */
export const MIN_GAP_PX = 12;

/** Side of the whole world in pixels at zoom 0, as deck.gl has it. */
const WORLD_PX = 512;

/** The grid is made in blocks of so many dots, so that a pan rarely makes a new one. */
const BLOCK = 32;

/** The most dots on one side. A tilted camera sees to the horizon, the grid does not go there. */
const MAX_SIDE = 192;

export interface DotGridView {
  longitude: number;
  latitude: number;
  zoom: number;
  width: number;
  height: number;
}

export interface DotGridFrame {
  /** Dots along one side of the world. */
  level: number;
  /** How strong the dots in between are, 0 to 1. */
  fine: number;
  /** First and last column and row, in whole blocks. */
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const toWorldX = (lng: number) => (lng + 180) / 360;
const toWorldY = (lat: number) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
};
const toLng = (x: number) => x * 360 - 180;
const toLat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

/** Which dots the camera needs, and how strong the ones in between are. */
export function dotGridFrame(view: DotGridView): DotGridFrame {
  const exact = view.zoom + Math.log2(WORLD_PX / MIN_GAP_PX);
  const step = Math.floor(exact);
  const level = 2 ** step;
  const gap = MIN_GAP_PX * 2 ** (exact - step);
  // Half the diagonal reaches every corner however the map is turned.
  const reach = Math.min(MAX_SIDE / 2, Math.hypot(view.width, view.height) / 2 / gap);
  const x = toWorldX(view.longitude) * level;
  const y = toWorldY(view.latitude) * level;
  const down = (value: number) => Math.floor(value / BLOCK) * BLOCK;
  const up = (value: number) => Math.ceil(value / BLOCK) * BLOCK;
  return {
    level,
    fine: exact - step,
    x0: down(x - reach),
    x1: up(x + reach),
    y0: down(y - reach),
    y1: up(y + reach),
  };
}

/** The two grids of a frame, as longitude and latitude. */
export function dotGridPoints({ level, x0, x1, y0, y1 }: Omit<DotGridFrame, "fine">): {
  coarse: [number, number][];
  between: [number, number][];
} {
  const coarse: [number, number][] = [];
  const between: [number, number][] = [];
  for (let y = y0; y < y1; y++) {
    const lat = toLat(y / level);
    for (let x = x0; x < x1; x++) {
      const isCoarse = x % 2 === 0 && y % 2 === 0;
      (isCoarse ? coarse : between).push([toLng(x / level), lat]);
    }
  }
  return { coarse, between };
}
