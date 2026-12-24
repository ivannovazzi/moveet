import { VEHICLE_LENGTH_M } from "@moveet/shared-types";
import type { VehicleType } from "../../types";

/** Room between two vehicles in a row at the kerb, m. */
const GAP_M = 1.5;
const HALF_WIDTH_M = 1.4;

/** Longer than any vehicle, so that those that touch are in neighbouring cells. */
const CELL_M = 16;
const METERS_PER_DEGREE = 111_320;
const RADIANS = Math.PI / 180;

/** The ground a vehicle takes up: its middle, the way it points and half its length, m. */
export interface Box {
  x: number;
  y: number;
  dx: number;
  dy: number;
  halfLength: number;
}

/** The ground taken up by vehicles that stand at the kerb. */
export class Ground {
  private readonly cells = new Map<string, Box[]>();
  /** Metres per degree of longitude, where the first vehicle was. */
  private kx = 0;

  /** A vehicle whose middle is `ahead` and `toTheRight` metres from a point. */
  boxAt(
    [lat, lng]: readonly [number, number],
    heading: number,
    type: VehicleType,
    ahead = 0,
    toTheRight = 0
  ): Box {
    this.kx ||= METERS_PER_DEGREE * Math.cos(lat * RADIANS);
    const dx = Math.sin(heading * RADIANS);
    const dy = Math.cos(heading * RADIANS);
    return {
      x: lng * this.kx + dx * ahead + dy * toTheRight,
      y: lat * METERS_PER_DEGREE + dy * ahead - dx * toTheRight,
      dx,
      dy,
      halfLength: VEHICLE_LENGTH_M[type] / 2,
    };
  }

  isFree(box: Box): boolean {
    const column = Math.floor(box.x / CELL_M);
    const row = Math.floor(box.y / CELL_M);
    for (let i = column - 1; i <= column + 1; i++) {
      for (let j = row - 1; j <= row + 1; j++) {
        if (this.cells.get(`${i},${j}`)?.some((other) => overlap(box, other))) return false;
      }
    }
    return true;
  }

  occupy(box: Box): void {
    const key = cellOf(box);
    const cell = this.cells.get(key);
    if (cell) cell.push(box);
    else this.cells.set(key, [box]);
  }

  release(box: Box): void {
    const key = cellOf(box);
    const cell = this.cells.get(key);
    const i = cell?.indexOf(box) ?? -1;
    if (!cell || i < 0) return;
    if (cell.length === 1) this.cells.delete(key);
    else cell.splice(i, 1);
  }

  clear(): void {
    this.cells.clear();
    this.kx = 0;
  }
}

function cellOf({ x, y }: Box): string {
  return `${Math.floor(x / CELL_M)},${Math.floor(y / CELL_M)}`;
}

/** Whether two vehicles, with the room between them, share ground. */
function overlap(a: Box, b: Box): boolean {
  const x = b.x - a.x;
  const y = b.y - a.y;
  for (const [ux, uy] of [
    [a.dx, a.dy],
    [a.dy, -a.dx],
    [b.dx, b.dy],
    [b.dy, -b.dx],
  ]) {
    const reach = [a, b].reduce(
      (sum, box) =>
        sum +
        (box.halfLength + GAP_M / 2) * Math.abs(box.dx * ux + box.dy * uy) +
        HALF_WIDTH_M * Math.abs(box.dy * ux - box.dx * uy),
      0
    );
    if (Math.abs(x * ux + y * uy) >= reach) return false;
  }
  return true;
}
