/**
 * Counts vehicles by the hexagon they are in.
 *
 * The hexagons cover the whole world from one fixed point, so the same place is
 * in the same hexagon in every count of that size. Only those with a vehicle in
 * them take up room: they are found through a hash table over typed arrays,
 * which a count fills again without making anything new.
 */
import { METERS_PER_PIXEL_AT_Z0 } from "./vehicleAppearance";

/** deck.gl's world is 512 units wide, whatever the zoom. */
const WORLD = 512;
const PER_LNG = WORLD / 360;
const RADIANS = Math.PI / 180;
/** So near the middle, in degrees, a cubic is as good as the logarithm, and faster. */
const NEAR = 0.5;

function mercator(lat: number): number {
  return (Math.asinh(Math.tan(lat * RADIANS)) * WORLD) / (2 * Math.PI);
}

/** The ground in deck.gl's units, measured from one point of it. */
export class GroundPlane {
  readonly unitsPerMeter: number;
  private readonly c1: number;
  private readonly c2: number;
  private readonly c3: number;
  private readonly middle: number;

  constructor(
    readonly lng: number,
    readonly lat: number
  ) {
    const cos = Math.cos(lat * RADIANS);
    const tan = Math.tan(lat * RADIANS);
    const sec = 1 / cos;
    this.unitsPerMeter = sec / METERS_PER_PIXEL_AT_Z0;
    this.middle = mercator(lat);
    this.c1 = sec * PER_LNG;
    this.c2 = ((sec * tan) / 2) * RADIANS * PER_LNG;
    this.c3 = ((sec * (sec * sec + tan * tan)) / 6) * RADIANS ** 2 * PER_LNG;
  }

  x(lng: number): number {
    return (lng - this.lng) * PER_LNG;
  }

  y(lat: number): number {
    const d = lat - this.lat;
    if (d > NEAR || d < -NEAR) return mercator(lat) - this.middle;
    return d * (this.c1 + d * (this.c2 + d * this.c3));
  }
}

const SQRT3 = Math.sqrt(3);

export class HexCount {
  /** Hexagons with a vehicle in them. */
  cells = 0;
  /** Middle to corner, in the units of the ground plane. */
  radius = 0;
  /** Vehicles in each of them. */
  counts = new Uint32Array(0);
  private columns = new Int32Array(0);
  private rows = new Int32Array(0);
  /** Hash table of cell numbers, from 1; 0 where there is none. */
  private table = new Int32Array(0);

  /** Start again at nothing, with room for `most` vehicles. */
  begin(radius: number, most: number): void {
    this.radius = radius;
    this.cells = 0;
    if (most > this.counts.length) {
      const size = 2 ** Math.ceil(Math.log2(Math.max(256, most)));
      this.counts = new Uint32Array(size);
      this.columns = new Int32Array(size);
      this.rows = new Int32Array(size);
      this.table = new Int32Array(size * 2);
    } else {
      this.table.fill(0);
    }
  }

  /** Count a vehicle at a place on the ground plane. */
  add(x: number, y: number): void {
    // Rows of hexagons with a corner up, each shifted by half a hexagon. In the
    // zigzag between two rows the nearer middle decides.
    const down = y / (1.5 * this.radius);
    const width = SQRT3 * this.radius;
    let row = Math.round(down);
    let shift = (row & 1) / 2;
    let column = Math.round(x / width - shift);
    const off = down - row;
    if (off > 1 / 3 || off < -1 / 3) {
      const otherRow = row + (off > 0 ? 1 : -1);
      const otherShift = (otherRow & 1) / 2;
      const otherColumn = Math.round(x / width - otherShift);
      const dx = x / width - column - shift;
      const otherDx = x / width - otherColumn - otherShift;
      const otherOff = down - otherRow;
      // Widths and rows in the same measure: a row is 1.5 radii, a width sqrt(3).
      if (otherDx * otherDx * 3 + otherOff * otherOff * 2.25 < dx * dx * 3 + off * off * 2.25) {
        row = otherRow;
        column = otherColumn;
        shift = otherShift;
      }
    }
    const { table, columns, rows } = this;
    const mask = table.length - 1;
    let at = this.home(column, row);
    for (let cell = table[at]; cell !== 0; cell = table[at]) {
      if (columns[cell - 1] === column && rows[cell - 1] === row) {
        this.counts[cell - 1]++;
        return;
      }
      at = (at + 1) & mask;
    }
    const cell = this.cells++;
    columns[cell] = column;
    rows[cell] = row;
    this.counts[cell] = 1;
    table[at] = cell + 1;
  }

  /** Vehicles in the hexagon that is `cell` in `other`, a count of the same size. */
  countIn(other: HexCount, cell: number): number {
    const column = other.columns[cell];
    const row = other.rows[cell];
    const { table, columns, rows } = this;
    if (table.length === 0) return 0;
    const mask = table.length - 1;
    let at = this.home(column, row);
    for (let i = table[at]; i !== 0; i = table[at]) {
      if (columns[i - 1] === column && rows[i - 1] === row) return this.counts[i - 1];
      at = (at + 1) & mask;
    }
    return 0;
  }

  /** The middle of a hexagon. */
  x(cell: number): number {
    return (this.columns[cell] + (this.rows[cell] & 1) / 2) * SQRT3 * this.radius;
  }

  y(cell: number): number {
    return this.rows[cell] * 1.5 * this.radius;
  }

  /** The fewest and the most vehicles in a hexagon that has any. */
  range(): [number, number] | null {
    if (this.cells === 0) return null;
    let min = this.counts[0];
    let max = min;
    for (let cell = 1; cell < this.cells; cell++) {
      const count = this.counts[cell];
      if (count < min) min = count;
      if (count > max) max = count;
    }
    return [min, max];
  }

  private home(column: number, row: number): number {
    const hash = Math.imul(column, 73856093) ^ Math.imul(row, 19349663);
    return (hash ^ (hash >>> 15)) & (this.table.length - 1);
  }
}
