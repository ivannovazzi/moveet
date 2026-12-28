/**
 * Where traffic has been in the last minutes, up to the point where the GPU takes
 * over: which vehicles add heat, how much, and what counts as a lot of it.
 *
 * A vehicle leaves its time on the ground it covers. One that drives past spreads
 * a few seconds along the road, one that stands in a jam piles them up on the
 * spot. On a main road it counts for more (`RoadWeights`). Older heat fades with simulated time. The heat is not turned down for
 * that: what is added gets heavier instead (`growth`), and everything is scaled
 * back once in a while (`takeFade`).
 *
 * The picture itself is made in a texture (`heatTextures`). A coarse copy is kept
 * here to know the scale without reading anything back from the GPU.
 */
import { STANDING_REASONS, type StandingReason } from "@moveet/shared-types";
import type { vehicleStore } from "@/hooks/vehicleStore";
import { MARK_PARKED } from "@/lib/conditions";
import type { GroundFrame } from "./groundFrame";
import type { RoadWeights } from "./roadWeights";

/** Heat falls to 1/e in this time: nine tenths of it are from the last ten minutes. */
export const FADE_MS = 260_000;
/** What the legend may call it. */
export const MEMORY_MS = 600_000;

/** Not in traffic: at the kerb with nothing to do, or loading at a stop. */
const AT_THE_KERB: readonly StandingReason[] = ["no_route", "destination"];
const offRoad = STANDING_REASONS.map((reason) => AT_THE_KERB.includes(reason));

/** Faster than this between two steps a vehicle was moved and did not drive. */
const MAX_SPEED_MPS = 70;
const MAX_SLACK_M = 30;
/** Further than this and the straight line between two steps is not the way it took. */
const MAX_WAY_M = 500;

/** Growth at which the heat is scaled back, far inside what half floats can hold. */
const MAX_GROWTH = Math.E;
/** After this much time without a step nothing is left. */
const FORGOTTEN_MS = 12 * FADE_MS;

/** Cells along the longer side of the coarse copy. */
const CELLS = 128;
/** This much of the heat is hotter than the top of the scale. */
const TOP_SHARE = 0.12;
/**
 * The top is at least this many times the usual heat where there is traffic.
 * Traffic that is the same everywhere is no build-up, and stays in the middle.
 */
const CONTRAST = 2.8;
/**
 * The least the top of the scale stands for, however little traffic there is:
 * vehicles per metre of road, and vehicles standing on one spot all the time. A
 * handful of vehicles is not a hot spot.
 */
const MIN_FLOW = 1 / 300;
const MIN_STANDING = 0.5;
/** Bins of the histogram behind the scale, this many to a doubling. */
const BINS = 160;
const BINS_PER_DOUBLING = 6;
const LEAST = 2 ** -20;

const SQRT_TAU = Math.sqrt(2 * Math.PI);

type Store = Pick<typeof vehicleStore, "slots" | "infoAt" | "standing"> & {
  motion: Pick<typeof vehicleStore.motion, "locate" | "at">;
};

/** Which vehicles the filters leave out and which are parked, by slot. */
export interface HeatFilter {
  hidden: Uint8Array;
  mark: Uint8Array;
}

/** Numbers to a segment. */
export const SEGMENT_SIZE = 5;

export class HeatField {
  /** The ways driven in the last step: from and to in frame coordinates, and the road's weight. */
  segments = new Float32Array(0);
  /** Number of segments. */
  count = 0;
  /** What each of them adds, times the weight of its road. */
  weight = 0;
  /** Simulated time taken in since the start, ms. */
  elapsed = 0;

  /** Coarse heat, and room for blurring it. */
  readonly grid: Float32Array;
  readonly columns: number;
  readonly rows: number;
  private readonly cellWidth: number;
  private readonly cellHeight: number;
  private readonly rowBlur: Float32Array;
  /** The coarse heat blurred for the last `top`, and the cell that is at the top. */
  readonly blurred: Float32Array;
  topCell = 0;
  private readonly bins = new Float32Array(BINS);

  /** The step being collected: its time (0 for none), the next slot and the last. */
  private passed = 0;
  private next = 0;
  private slots = 0;

  private growth = 1;
  private fade = 1;
  /** Where each vehicle was at the last step, by slot; NaN when that is not known. */
  private last = new Float32Array(0);

  /** Without `roads` heat counts the same everywhere. */
  constructor(
    readonly frame: GroundFrame,
    private readonly roads?: RoadWeights
  ) {
    const cell = Math.max(frame.width, frame.height) / CELLS;
    this.columns = Math.max(1, Math.round(frame.width / cell));
    this.rows = Math.max(1, Math.round(frame.height / cell));
    this.cellWidth = frame.width / this.columns;
    this.cellHeight = frame.height / this.rows;
    this.grid = new Float32Array(this.columns * this.rows);
    this.rowBlur = new Float32Array(this.columns * this.rows);
    this.blurred = new Float32Array(this.columns * this.rows);
  }

  /** Start over with cold ground. */
  clear(): void {
    this.grid.fill(0);
    this.blurred.fill(0);
    this.last.fill(Number.NaN);
    this.growth = 1;
    this.fade = 1;
    this.elapsed = 0;
    this.count = 0;
    this.passed = 0;
  }

  /** Let `ms` of simulated time pass that nobody saw the vehicles in. */
  skip(ms: number): void {
    const unseen = this.passed + ms;
    this.passed = 0;
    this.last.fill(Number.NaN);
    this.count = 0;
    if (unseen >= FORGOTTEN_MS) this.clear();
    else this.age(unseen);
  }

  /**
   * Begin a step: `ms` of simulated time have passed. The vehicles are looked at in
   * parts (`collect`), since tens of thousands at once would hold up a frame, and
   * nothing here changes before all of them are in (`finish`).
   */
  begin(ms: number, slots: number): void {
    this.passed = ms;
    this.next = 0;
    this.slots = slots;
    this.count = 0;
    if (slots * 2 > this.last.length) this.makeRoom(slots);
  }

  /** Whether a step has been begun and not finished. */
  get isCollecting(): boolean {
    return this.passed > 0;
  }

  /** Take in where the next `most` vehicles got to. Returns whether that was all. */
  collect(store: Store, filter: HeatFilter, most: number): boolean {
    const { frame, last, segments, roads } = this;
    const reach = Math.min(MAX_WAY_M, (MAX_SPEED_MPS * this.passed) / 1000 + MAX_SLACK_M);
    const { at } = store.motion;
    const end = Math.min(this.slots, this.next + most);
    let count = this.count;
    for (let slot = this.next; slot < end; slot++) {
      const lastU = last[slot * 2];
      const lastV = last[slot * 2 + 1];
      last[slot * 2] = Number.NaN;
      if (!store.infoAt(slot) || filter.hidden[slot] || filter.mark[slot] === MARK_PARKED) continue;
      const reason = store.standing[slot];
      if (reason > 0 && offRoad[reason - 1]) continue;
      if (!store.motion.locate(slot)) continue;
      const u = frame.u(at[1]);
      const v = frame.v(at[0]);
      if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) continue;
      last[slot * 2] = u;
      last[slot * 2 + 1] = v;
      const drove = Math.hypot((u - lastU) * frame.width, (v - lastV) * frame.height) <= reach;
      const i = count++ * SEGMENT_SIZE;
      segments[i] = drove ? lastU : u;
      segments[i + 1] = drove ? lastV : v;
      segments[i + 2] = u;
      segments[i + 3] = v;
      segments[i + 4] = roads ? roads.at(u, v) : 1;
    }
    this.count = count;
    this.next = end;
    return end === this.slots;
  }

  /** Add what was collected to the heat. */
  finish(): void {
    const { passed, segments, grid, columns, rows } = this;
    this.passed = 0;
    this.age(passed);
    this.elapsed += passed;
    // What is left at the end of the step of heat given off all through it.
    const weight = (1 - Math.exp(-passed / FADE_MS)) * this.growth;
    this.weight = weight;
    for (let i = 0; i < this.count * SEGMENT_SIZE; i += SEGMENT_SIZE) {
      grid[Math.floor(segments[i + 3] * rows) * columns + Math.floor(segments[i + 2] * columns)] +=
        weight * segments[i + 4];
    }
  }

  /** What to scale the texture by before the last step goes in; 1 for nothing to do. */
  takeFade(): number {
    const fade = this.fade;
    this.fade = 1;
    return fade;
  }

  /**
   * The heat that the top of the colour scale stands for when the ground is blurred
   * over `sigma` metres, in the unit the texture is in now. Heat is told per metre
   * of road, not per area: a street then keeps its colour whether it is blurred
   * over a wide strip or a narrow one, and so while the map zooms.
   */
  top(sigma: number): number {
    // Until the memory is full there is less heat everywhere. Half of that is
    // made up for, so that the map warms up and is still worth a look at first.
    const filled = Math.sqrt(1 - Math.exp(-this.elapsed / FADE_MS));
    const measured = filled > 0 ? this.measure(sigma) / filled : 0;
    const least = Math.max(MIN_FLOW, MIN_STANDING / (sigma * SQRT_TAU));
    const top = Math.max(measured, least * this.growth);
    this.topCell = top / this.perCell(sigma);
    return top;
  }

  /** The least `top` can be, in the same unit. For comparing two tops over time. */
  get unit(): number {
    return this.growth;
  }

  private age(ms: number): void {
    this.growth *= Math.exp(ms / FADE_MS);
    if (this.growth < MAX_GROWTH) return;
    const fade = 1 / this.growth;
    for (let i = 0; i < this.grid.length; i++) this.grid[i] *= fade;
    this.fade *= fade;
    this.growth = 1;
  }

  /** The coarse copy cannot be blurred over less than a cell. */
  private spread(sigma: number): number {
    return Math.max(sigma, this.cellWidth, this.cellHeight);
  }

  /** From the heat in a blurred cell to heat per metre of road. */
  private perCell(sigma: number): number {
    return (this.spread(sigma) * SQRT_TAU) / (this.cellWidth * this.cellHeight);
  }

  /** What counts as a lot of heat in what is on the ground now. */
  private measure(sigma: number): number {
    const { grid, rowBlur, blurred, columns, rows, bins } = this;
    const across = this.spread(sigma);
    const toLine = this.perCell(sigma);
    blurRows(grid, rowBlur, columns, rows, across / this.cellWidth);
    // Turned over by the first pass, so that the second is the same again.
    blurRows(rowBlur, blurred, rows, columns, across / this.cellHeight);
    const least = LEAST * this.growth;
    const total = fillBins(blurred, toLine, least, bins);
    if (total === 0) return 0;
    const high = least * this.level(total * TOP_SHARE);
    const usual = least * this.level(total / 2);
    return Math.max(high, usual * CONTRAST);
  }

  /** The level that `share` of the heat in the histogram lies above. */
  private level(share: number): number {
    const { bins } = this;
    let above = 0;
    let bin = BINS;
    while (bin > 1 && above + bins[bin - 1] < share) above += bins[--bin];
    // Within the bin, so that the scale does not go up and down in steps.
    const part = bins[bin - 1] > 0 ? Math.min(1, (share - above) / bins[bin - 1]) : 0;
    return 2 ** ((bin - part) / BINS_PER_DOUBLING);
  }

  private makeRoom(slots: number): void {
    const size = Math.max(256, slots, this.last.length);
    const last = new Float32Array(size * 2).fill(Number.NaN);
    last.set(this.last);
    this.last = last;
    this.segments = new Float32Array(size * SEGMENT_SIZE);
  }
}

// These two go over every cell. They stand outside the class so that they get
// compiled once: inside, each change to the kind of number that a field of it
// holds had them compiled again, which took several milliseconds.

const kernel = new Float32Array(64);

/** Blur each row of `from` over `sigma` cells into a column of `to`. */
function blurRows(
  from: Float32Array,
  to: Float32Array,
  columns: number,
  rows: number,
  sigma: number
): void {
  const reach = Math.min(kernel.length - 1, Math.ceil(sigma * 2.5));
  let whole = 0;
  for (let i = 0; i <= reach; i++) {
    kernel[i] = Math.exp(-0.5 * (i / sigma) ** 2);
    whole += i === 0 ? kernel[i] : 2 * kernel[i];
  }
  for (let y = 0; y < rows; y++) {
    const row = y * columns;
    for (let x = 0; x < columns; x++) {
      let sum = 0;
      const last = Math.min(columns - 1, x + reach);
      for (let i = Math.max(0, x - reach); i <= last; i++) {
        sum += from[row + i] * kernel[Math.abs(i - x)];
      }
      to[x * rows + y] = sum / whole;
    }
  }
}

/** Sort heat above `least` into `bins` by how hot it is. Returns how much there is. */
function fillBins(cells: Float32Array, scale: number, least: number, bins: Float32Array): number {
  bins.fill(0);
  let total = 0;
  for (let i = 0; i < cells.length; i++) {
    const heat = cells[i] * scale;
    if (heat <= least) continue;
    total += heat;
    const bin = Math.floor(Math.log2(heat / least) * BINS_PER_DOUBLING);
    bins[Math.min(BINS - 1, bin)] += heat;
  }
  return total;
}

/** How wide the heat is blurred on screen, in pixels: `[zoom, sigma]`. */
const BLUR_PX = [
  [11, 7.5],
  [13, 9.5],
  [15, 15],
  [17, 22],
] as const;
/** Two lanes and their kerbs: no narrower than this, however close the camera. */
const MIN_BLUR_M = 12;

/**
 * The ground distance the heat is blurred over, m. From far off whole areas and
 * corridors run together, close up each street is on its own. It grows more
 * slowly than the ground shrinks, so nothing swells on screen while zooming in.
 */
export function blurAt(zoom: number, metersPerPixel: number): number {
  let px: number = BLUR_PX[0][1];
  for (let i = 1; i < BLUR_PX.length; i++) {
    const [from, narrow] = BLUR_PX[i - 1];
    const [to, wide] = BLUR_PX[i];
    px += (wide - narrow) * Math.min(1, Math.max(0, (zoom - from) / (to - from)));
  }
  return Math.max(MIN_BLUR_M, px * metersPerPixel);
}
