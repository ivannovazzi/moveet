import fs from "fs";
import type { FeatureCollection, LineString, Position } from "geojson";
import { type ElevationOptions, type HeightAt, loadElevation } from "./elevationModel.js";

/**
 * Gives every point of the roads its height above sea level, as the third number of
 * its GeoJSON coordinate.
 *
 * The model is of the surface, with buildings and trees, on a 30 m grid. Taken as it
 * is, a street between houses goes up and down by metres. So the heights are
 * smoothed, not on the grid but along the roads, all of them at once: a junction gets
 * one height, and a road beside a slope does not take on the height of the slope.
 *
 * The heights h minimize, with the model's heights m:
 *
 *   sum over points  w (h - m)^2  +  sum over segments  SMOOTHING_M^2 (h1 - h2)^2 / length
 *
 * where w is the length of road the point stands for. Points on a bridge or in a
 * tunnel have w = 0, as the model shows the valley or the hill there. What is left for
 * them is a straight line between the ends.
 */

/** Bumps much shorter than this disappear, hills stay. */
const SMOOTHING_M = 30;
/**
 * Weight of a model height above the road against one below it. Houses and trees are
 * only ever above it.
 */
const ABOVE_WEIGHT = 0.2;
const REWEIGHTINGS = 8;
const MAX_ITERATIONS = 2000;
const TOLERANCE_M = 1e-3;
/** With more points than this unknown to the model, there are no heights for the map. */
const MAX_UNKNOWN_SHARE = 0.01;

const METERS_PER_DEGREE = 111_195;

export interface RoadGraph {
  points: Position[];
  /** Per segment: its points, length in metres, and 1 for a bridge or tunnel. */
  from: Int32Array;
  to: Int32Array;
  length: Float64Array;
  raised: Uint8Array;
}

const isSet = (tag: unknown) => tag !== undefined && tag !== null && tag !== "no";
const keyOf = ([lon, lat]: Position) => `${lon},${lat}`;

function lines(network: FeatureCollection) {
  return network.features.flatMap(({ geometry, properties }) =>
    geometry?.type === "LineString"
      ? [
          {
            coordinates: (geometry as LineString).coordinates,
            tags: properties ?? {},
          },
        ]
      : []
  );
}

/** Roads meet where they have a point in common, as in OpenStreetMap. */
export function roadGraph(network: FeatureCollection): RoadGraph {
  const index = new Map<string, number>();
  const points: Position[] = [];
  const [from, to, length, raised]: number[][] = [[], [], [], []];
  for (const { coordinates, tags } of lines(network)) {
    const isRaised = isSet(tags.bridge) || isSet(tags.tunnel) ? 1 : 0;
    let previous = -1;
    for (const point of coordinates) {
      const key = keyOf(point);
      let i = index.get(key);
      if (i === undefined) {
        i = points.length;
        index.set(key, i);
        points.push(point);
      }
      if (previous >= 0 && previous !== i) {
        const [a, b] = [points[previous], point];
        const east = (b[0] - a[0]) * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180);
        from.push(previous);
        to.push(i);
        // Two points can be all but the same; that must not outweigh all others.
        length.push(Math.max(0.1, Math.hypot(east, b[1] - a[1]) * METERS_PER_DEGREE));
        raised.push(isRaised);
      }
      previous = i;
    }
  }
  return {
    points,
    from: Int32Array.from(from),
    to: Int32Array.from(to),
    length: Float64Array.from(length),
    raised: Uint8Array.from(raised),
  };
}

/** Smooths the model's heights at the points; NaN where it has none. */
export function smoothHeights(graph: RoadGraph, model: Float64Array): Float64Array {
  const { from, to, length, raised } = graph;
  const n = model.length;
  let known = 0;
  let sum = 0;
  for (const height of model) {
    if (Number.isNaN(height)) continue;
    known++;
    sum += height;
  }
  const h = model.map((height) => (Number.isNaN(height) ? sum / known : height));

  const share = new Float64Array(n);
  const stiffness = length.map((l) => SMOOTHING_M ** 2 / l);
  const addShares = (all: boolean) => {
    for (let e = 0; e < length.length; e++) {
      if (raised[e] && !all) continue;
      for (const i of [from[e], to[e]]) {
        if (!Number.isNaN(model[i])) share[i] += length[e] / 2;
      }
    }
  };
  addShares(false);
  // Nothing but bridges: then the model has to do for them.
  if (!share.some((s) => s > 0)) addShares(true);

  const weight = share.slice();
  for (let round = 0; round < REWEIGHTINGS; round++) {
    if (round > 0) {
      for (let i = 0; i < n; i++) {
        weight[i] = 2 * share[i] * (model[i] > h[i] ? ABOVE_WEIGHT : 1 - ABOVE_WEIGHT);
      }
    }
    solve(graph, stiffness, weight, model, h);
  }
  return h;
}

/** Conjugate gradients on the normal equations, improving `h` in place. */
function solve(
  { from, to }: RoadGraph,
  stiffness: Float64Array,
  weight: Float64Array,
  model: Float64Array,
  h: Float64Array
): void {
  const n = h.length;
  const apply = (x: Float64Array, out: Float64Array) => {
    for (let i = 0; i < n; i++) out[i] = weight[i] * x[i];
    for (let e = 0; e < from.length; e++) {
      const pull = stiffness[e] * (x[from[e]] - x[to[e]]);
      out[from[e]] += pull;
      out[to[e]] -= pull;
    }
  };
  const diagonal = weight.slice();
  for (let e = 0; e < from.length; e++) {
    diagonal[from[e]] += stiffness[e];
    diagonal[to[e]] += stiffness[e];
  }
  const applied = new Float64Array(n);
  apply(h, applied);
  const residual = new Float64Array(n);
  const step = new Float64Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    residual[i] = (weight[i] > 0 ? weight[i] * model[i] : 0) - applied[i];
    step[i] = diagonal[i] > 0 ? residual[i] / diagonal[i] : 0;
    energy += residual[i] * step[i];
  }
  for (let iteration = 0; iteration < MAX_ITERATIONS && energy > 0; iteration++) {
    apply(step, applied);
    let curvature = 0;
    for (let i = 0; i < n; i++) curvature += step[i] * applied[i];
    if (!(curvature > 0)) return;
    const size = energy / curvature;
    let largest = 0;
    let next = 0;
    for (let i = 0; i < n; i++) {
      h[i] += size * step[i];
      residual[i] -= size * applied[i];
      largest = Math.max(largest, Math.abs(size * step[i]));
      if (diagonal[i] > 0) next += residual[i] ** 2 / diagonal[i];
    }
    if (largest < TOLERANCE_M) return;
    const keep = next / energy;
    energy = next;
    for (let i = 0; i < n; i++) {
      step[i] = (diagonal[i] > 0 ? residual[i] / diagonal[i] : 0) + keep * step[i];
    }
  }
}

/** Writes heights into the roads of `network`, to 0.1 m. Returns the number of points. */
export function setHeights(network: FeatureCollection, heightAt: HeightAt): number {
  const graph = roadGraph(network);
  const model = Float64Array.from(graph.points, ([lon, lat]) => heightAt(lon, lat));
  const unknown = model.reduce((count, height) => count + (Number.isNaN(height) ? 1 : 0), 0);
  if (unknown > model.length * MAX_UNKNOWN_SHARE) {
    throw new Error("The elevation model does not cover the area");
  }
  const smoothed = smoothHeights(graph, model);
  const heights = new Map(graph.points.map((point, i) => [keyOf(point), smoothed[i]]));
  for (const { coordinates } of lines(network)) {
    for (const point of coordinates) {
      point[2] = Math.round((heights.get(keyOf(point)) as number) * 10) / 10;
    }
  }
  return graph.points.length;
}

/** Downloads what is needed and gives the roads their heights. On an error nothing has changed. */
export async function addHeights(
  network: FeatureCollection,
  options: ElevationOptions
): Promise<number> {
  const places = lines(network).flatMap(({ coordinates }) => coordinates);
  return setHeights(network, await loadElevation(places, options));
}

/** The same for a network file, which is replaced in one go. */
export async function addHeightsToFile(file: string, options: ElevationOptions): Promise<number> {
  const network = JSON.parse(fs.readFileSync(file, "utf8")) as FeatureCollection;
  const points = await addHeights(network, options);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(network));
  fs.renameSync(`${file}.tmp`, file);
  return points;
}
