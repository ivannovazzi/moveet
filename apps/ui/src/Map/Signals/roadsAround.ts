/**
 * The roads around a few places, in metres from each of them. Signals stand at the
 * kerb of junctions, and where that is depends on every road that meets there.
 */
import { roadWidthMeters } from "@/components/Map/components/roadStyle";
import type { RoadNetwork } from "@/types";

const METERS_PER_DEGREE = 111_320;
/** Roads further from a place than this are left out, metres. */
const REACH_M = 60;
const CELL_DEG = REACH_M / METERS_PER_DEGREE;

/** East and north of the place, metres. */
export type Meters = [east: number, north: number];
export type LngLat = [lng: number, lat: number];

/** A straight piece of road. */
export interface Road {
  from: Meters;
  to: Meters;
  halfWidth: number;
}

export function toMeters([lng, lat]: LngLat, [lng0, lat0]: LngLat): Meters {
  return [
    (lng - lng0) * METERS_PER_DEGREE * Math.cos((lat0 * Math.PI) / 180),
    (lat - lat0) * METERS_PER_DEGREE,
  ];
}

export function toLngLat([east, north]: Meters, [lng0, lat0]: LngLat): LngLat {
  return [
    lng0 + east / (METERS_PER_DEGREE * Math.cos((lat0 * Math.PI) / 180)),
    lat0 + north / METERS_PER_DEGREE,
  ];
}

/** How far a point is from the edge of a road, metres; negative on the road. */
export function distanceToKerb([x, y]: Meters, { from, to, halfWidth }: Road): number {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const along = ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy || 1);
  const t = Math.min(1, Math.max(0, along));
  return Math.hypot(x - from[0] - t * dx, y - from[1] - t * dy) - halfWidth;
}

/** The roads around each of `places`, in their order. Reads the network once. */
export function roadsAround(places: readonly LngLat[], network: RoadNetwork): Road[][] {
  const around: Road[][] = places.map(() => []);
  const cells = new Map<string, number[]>();
  // A degree of longitude is shorter than one of latitude, by as much as the first
  // place says: a map is not large enough for the others to differ.
  const lngCell = CELL_DEG / Math.max(0.05, Math.cos(((places[0]?.[1] ?? 0) * Math.PI) / 180));
  const column = (lng: number) => Math.floor(lng / lngCell);
  const row = (lat: number) => Math.floor(lat / CELL_DEG);
  places.forEach(([lng, lat], i) => {
    for (let c = column(lng) - 1; c <= column(lng) + 1; c++) {
      for (let r = row(lat) - 1; r <= row(lat) + 1; r++) {
        const key = `${c},${r}`;
        const cell = cells.get(key);
        if (cell) cell.push(i);
        else cells.set(key, [i]);
      }
    }
  });

  const near = new Set<number>();
  for (const { geometry, properties } of network.features) {
    const line = geometry.coordinates as LngLat[];
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      near.clear();
      for (let c = column(Math.min(a[0], b[0])); c <= column(Math.max(a[0], b[0])); c++) {
        for (let r = row(Math.min(a[1], b[1])); r <= row(Math.max(a[1], b[1])); r++) {
          for (const place of cells.get(`${c},${r}`) ?? []) near.add(place);
        }
      }
      if (near.size === 0) continue;
      const halfWidth = roadWidthMeters(properties) / 2;
      for (const place of near) {
        const road = {
          from: toMeters(a, places[place]),
          to: toMeters(b, places[place]),
          halfWidth,
        };
        if (distanceToKerb([0, 0], road) < REACH_M) around[place].push(road);
      }
    }
  }
  return around;
}
