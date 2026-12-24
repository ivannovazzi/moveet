/**
 * Keeps enlarged vehicles from overlapping in a queue.
 *
 * Out to about zoom 18 vehicles are drawn larger than life, and the two metres
 * between the bumpers of a queue are not. So a vehicle with another one close
 * behind it in its lane is drawn only as long as the distance between their
 * front bumpers allows: at true scale, which never overlaps, if it has to be,
 * but not smaller than can still be seen.
 */

/** The vehicle store, as far as this reads it. */
export interface QueueSource {
  slots: number;
  /** Where the vehicles are drawn, in their lanes, and the way they point. */
  roadLat: ArrayLike<number>;
  roadLng: ArrayLike<number>;
  roadHeading: ArrayLike<number>;
  /** How far the front bumper is ahead of that, metres. */
  bumper: ArrayLike<number>;
}

const METERS_PER_DEGREE = 111_320;
/** Vehicles further to the side than this are in another lane, metres. */
const LANE_M = 2.4;
/** Headings further apart than this are not one queue. */
const SAME_WAY_COS = Math.cos((35 * Math.PI) / 180);
/** Share of the room to fill, which leaves a gap that can be seen. */
const FILL = 0.88;
/** Vehicles looked at per cell: a jam has no need for more to find the next one. */
const MAX_PER_CELL = 32;
/** How much of the way to its new size a vehicle goes per frame. */
const EASE = 0.14;
/** East, north, and the heading's sine and cosine. */
const ROW = 4;

const cellOf = (column: number, row: number) => column * 1_000_003 + row;

export class QueueFit {
  /** Largest scale that fits, per slot; Infinity where nothing is behind. */
  private room = new Float32Array(0);
  /** The scale drawn last, which eases towards the wanted one. */
  private drawn = new Float32Array(0);
  private cells = new Map<number, number[]>();
  /** The round being measured: its slots, and where each is and points, in metres. */
  private slots: number[] = [];
  private rows = new Float64Array(0);
  private reach = 1;
  private next = 0;

  /** Whether a round has been begun that `measure` is not through with. */
  get isMeasuring(): boolean {
    return this.next < this.slots.length;
  }

  /**
   * Begins to measure the room behind each of `visible`, up to `reach` metres:
   * the length of the longest vehicle as drawn.
   */
  begin(store: QueueSource, visible: readonly number[], reach: number): void {
    const { roadLat, roadLng, roadHeading, bumper } = store;
    if (roadLat.length > this.room.length) {
      this.room = new Float32Array(roadLat.length).fill(Number.POSITIVE_INFINITY);
      const drawn = new Float32Array(roadLat.length);
      drawn.set(this.drawn);
      this.drawn = drawn;
      this.rows = new Float64Array(roadLat.length * ROW);
    }
    this.slots = visible.slice();
    this.next = 0;
    this.reach = reach;
    this.cells.clear();
    if (visible.length === 0) return;
    const { rows } = this;
    const lngMeters = METERS_PER_DEGREE * Math.cos((roadLat[visible[0]] * Math.PI) / 180);
    for (let i = 0; i < visible.length; i++) {
      const slot = visible[i];
      const angle = (roadHeading[slot] * Math.PI) / 180;
      const east = Math.sin(angle);
      const north = Math.cos(angle);
      const x = roadLng[slot] * lngMeters + east * bumper[slot];
      const y = roadLat[slot] * METERS_PER_DEGREE + north * bumper[slot];
      rows[i * ROW] = x;
      rows[i * ROW + 1] = y;
      rows[i * ROW + 2] = east;
      rows[i * ROW + 3] = north;
      const key = cellOf(Math.floor(x / reach), Math.floor(y / reach));
      const cell = this.cells.get(key);
      if (!cell) this.cells.set(key, [i]);
      else if (cell.length < MAX_PER_CELL) cell.push(i);
    }
  }

  /**
   * Measures the next `count` vehicles of the round, so that a large fleet is
   * spread over several frames. `lengthOf` is a slot's true length.
   */
  measure(count: number, lengthOf: (slot: number) => number): void {
    const { slots, rows, cells, reach } = this;
    const end = Math.min(slots.length, this.next + count);
    for (let i = this.next; i < end; i++) {
      const at = i * ROW;
      const [x, y, east, north] = [rows[at], rows[at + 1], rows[at + 2], rows[at + 3]];
      const [column, row] = [Math.floor(x / reach), Math.floor(y / reach)];
      let nearest = Number.POSITIVE_INFINITY;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const cell = cells.get(cellOf(column + dx, row + dy));
          if (!cell) continue;
          for (let c = 0; c < cell.length; c++) {
            const other = cell[c] * ROW;
            const e = rows[other] - x;
            const n = rows[other + 1] - y;
            const behind = -(e * east + n * north);
            if (behind <= 0.5 || behind >= nearest) continue;
            if (Math.abs(e * north - n * east) > LANE_M) continue;
            if (rows[other + 2] * east + rows[other + 3] * north < SAME_WAY_COS) continue;
            nearest = behind;
          }
        }
      }
      this.room[slots[i]] = (nearest * FILL) / lengthOf(slots[i]);
    }
    this.next = end;
  }

  /**
   * The scale to draw `slot` at this frame, wanting `wanted` and never under
   * `least`. A vehicle that was not drawn yet starts at its size.
   */
  scale(slot: number, wanted: number, least: number): number {
    const room = this.room[slot] ?? Number.POSITIVE_INFINITY;
    const target = Math.max(Math.min(wanted, room), Math.min(wanted, least), 1);
    // Kept as a share of the wanted size, so that zooming is not eased with it.
    const share = target / wanted;
    const last = this.drawn[slot];
    const next = last > 0 ? last + (share - last) * EASE : share;
    if (slot < this.drawn.length) this.drawn[slot] = next;
    return Math.max(1, next * wanted);
  }
}
