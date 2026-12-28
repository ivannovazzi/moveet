/**
 * How much a vehicle's heat counts, by the road it is on.
 *
 * Counted alike, the vehicles of a dozen side streets close together add up to
 * more heat than a jam on the one main road between them. That hides what the
 * map is asked for: a jam matters more on a road that the whole city drives on.
 */
import { trafficFromZoom } from "../trafficRoads";
import type { GroundFrame } from "./groundFrame";

/** By the zoom from which the traffic colours show a road, so that both agree on what is a main road. */
const MAIN = 1;
const COLLECTOR = 0.6;
const SMALL = 0.2;
const MAIN_UP_TO_ZOOM = 12;
const COLLECTOR_UP_TO_ZOOM = 13;

/** Lanes lie this far to the side of the line that stands for the road, m. */
const REACH_M = 12;
/** Ground under one cell, m, as far as the largest grid allows. */
const CELL_M = 8;
const MAX_CELLS = 2048;

interface Road {
  geometry: { coordinates: readonly (readonly number[])[] };
  properties?: { highway?: string };
}

function weightOf(highway: string | undefined): number {
  const zoom = trafficFromZoom(highway);
  if (zoom <= MAIN_UP_TO_ZOOM) return MAIN;
  return zoom <= COLLECTOR_UP_TO_ZOOM ? COLLECTOR : SMALL;
}

export class RoadWeights {
  private readonly columns: number;
  private readonly rows: number;
  /** Weight of the largest road in each cell, in hundredths; 0 where there are only small ones. */
  private readonly cells: Uint8Array;
  private readonly small: number;

  constructor(frame: GroundFrame, roads: readonly Road[]) {
    const cell = Math.max(CELL_M, Math.max(frame.width, frame.height) / MAX_CELLS);
    this.columns = Math.ceil(frame.width / cell);
    this.rows = Math.ceil(frame.height / cell);
    this.cells = new Uint8Array(this.columns * this.rows);

    const weights = roads.map(({ properties }) => weightOf(properties?.highway));
    // On a map without main roads the largest ones there are take their place.
    const largest = weights.reduce((most, weight) => Math.max(most, weight), SMALL);
    this.small = SMALL / largest;
    roads.forEach(({ geometry }, i) => {
      if (weights[i] > SMALL) this.draw(frame, geometry.coordinates, weights[i] / largest);
    });
  }

  /** The weight at a place in the frame, 0 to 1. */
  at(u: number, v: number): number {
    const cell =
      this.cells[Math.floor(v * this.rows) * this.columns + Math.floor(u * this.columns)];
    return cell > 0 ? cell / 100 : this.small;
  }

  private draw(frame: GroundFrame, line: readonly (readonly number[])[], weight: number): void {
    const { columns, rows } = this;
    const value = Math.round(weight * 100);
    const reach = REACH_M / (frame.width / columns);
    for (let i = 1; i < line.length; i++) {
      const x0 = frame.u(line[i - 1][0]) * columns;
      const y0 = frame.v(line[i - 1][1]) * rows;
      const dx = frame.u(line[i][0]) * columns - x0;
      const dy = frame.v(line[i][1]) * rows - y0;
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
      for (let step = 0; step <= steps; step++) {
        this.stamp(x0 + (dx * step) / steps, y0 + (dy * step) / steps, reach, value);
      }
    }
  }

  private stamp(x: number, y: number, reach: number, value: number): void {
    const { cells, columns, rows } = this;
    const right = Math.min(columns - 1, Math.floor(x + reach));
    const top = Math.min(rows - 1, Math.floor(y + reach));
    for (let row = Math.max(0, Math.floor(y - reach)); row <= top; row++) {
      for (let column = Math.max(0, Math.floor(x - reach)); column <= right; column++) {
        const cell = row * columns + column;
        if (value > cells[cell]) cells[cell] = value;
      }
    }
  }
}
