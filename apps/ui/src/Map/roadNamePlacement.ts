/**
 * Where street names go: along the road, on a stretch straight enough to carry
 * them, repeated on long roads.
 *
 * A road is mapped in many short pieces, few of them long enough for its name,
 * so the pieces of one name are first joined end to end. That happens when a
 * name first comes into view and is kept, because a large network has a hundred
 * thousand pieces and a street-level view shows a few hundred.
 *
 * The spots depend on the zoom and never on the view, so a name does not slide
 * along its street while the map is panned.
 */
import type { Position, RoadNetwork } from "@/types";
import { estimateLabelSize } from "@/lib/mapLabels";
import { METERS_PER_PIXEL_AT_Z0 } from "./Vehicle/vehicleAppearance";
import { isMajorRoad } from "@/components/Map/components/roadStyle";
import { computeFeatureBounds, type FeatureBounds } from "@/components/Map/components/roadCulling";

type RoadFeature = RoadNetwork["features"][number];
type LngLat = [number, number];

export const ROAD_NAME_SIZE = 11;
/** Room along the road beyond the text itself, in pixels. */
const NAME_MARGIN_PX = 10;
/** How far apart the same name is repeated, along the road and across to its other pieces. */
const REPEAT_PX = 500;
/** How much shorter than the road under it the straight line may be. */
const MIN_STRAIGHTNESS = 0.985;
const METERS_PER_DEGREE = 111_320;

export interface RoadName {
  id: string;
  text: string;
  position: LngLat;
  /** Degrees counterclockwise from east, along the road. */
  angle: number;
  major: boolean;
}

export interface GeoBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Joined pieces of one road: vertices, and the metres along it to each. */
interface Stretch {
  points: LngLat[];
  along: number[];
  major: boolean;
}

export class RoadNameIndex {
  private pieces = new Map<string, RoadFeature[]>();
  private bounds: FeatureBounds[];
  private stretches = new Map<string, Stretch[]>();

  constructor(private features: readonly RoadFeature[]) {
    this.bounds = computeFeatureBounds(features);
    for (const feature of features) {
      const name = feature.properties.name;
      if (!name || feature.geometry.coordinates.length < 2) continue;
      const same = this.pieces.get(name);
      if (same) same.push(feature);
      else this.pieces.set(name, [feature]);
    }
  }

  /** The names to write inside `box` at `zoom`. */
  place(box: GeoBox, zoom: number): RoadName[] {
    const { west, south, east, north } = box;
    const inView = new Set<string>();
    this.features.forEach((feature, i) => {
      const name = feature.properties.name;
      if (!name || inView.has(name)) return;
      const [minLng, minLat, maxLng, maxLat] = this.bounds[i];
      if (maxLng < west || minLng > east || maxLat < south || minLat > north) return;
      inView.add(name);
    });

    const names: RoadName[] = [];
    for (const name of inView) {
      const placed = this.placeOne(name, zoom);
      for (const label of placed) {
        const [lng, lat] = label.position;
        if (lng >= west && lng <= east && lat >= south && lat <= north) names.push(label);
      }
    }
    return names;
  }

  private placeOne(name: string, zoom: number): RoadName[] {
    const placed: RoadName[] = [];
    for (const { points, along, major } of this.stretchesOf(name)) {
      const metersPerPixel =
        (METERS_PER_PIXEL_AT_Z0 * Math.cos((points[0][1] * Math.PI) / 180)) / 2 ** zoom;
      const need =
        (estimateLabelSize(name, ROAD_NAME_SIZE).w + 2 * NAME_MARGIN_PX) * metersPerPixel;
      const length = along[along.length - 1];
      if (length < need) continue;
      const repeat = REPEAT_PX * metersPerPixel;
      const count = Math.max(1, Math.floor(length / repeat));
      for (let i = 0; i < count; i++) {
        const middle = (length * (i + 0.5)) / count;
        const start = pointAt(points, along, middle - need / 2);
        const end = pointAt(points, along, middle + need / 2);
        const [dx, dy] = metersBetween(start, end);
        if (Math.hypot(dx, dy) < need * MIN_STRAIGHTNESS) continue;
        const position: LngLat = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
        // The other carriageway, a parallel service road or the arms of a roundabout
        // say the same thing.
        const tooClose = placed.some(
          (other) => Math.hypot(...metersBetween(other.position, position)) < repeat * 0.9
        );
        if (tooClose) continue;
        placed.push({
          id: `road-name-${name}-${position[0].toFixed(5)}-${position[1].toFixed(5)}`,
          text: name,
          position,
          angle: (Math.atan2(dy, dx) * 180) / Math.PI,
          major,
        });
      }
    }
    return placed;
  }

  private stretchesOf(name: string): Stretch[] {
    let joined = this.stretches.get(name);
    if (!joined) {
      joined = join(this.pieces.get(name) ?? []);
      this.stretches.set(name, joined);
    }
    return joined;
  }
}

/** Where along a road to look for room for its name, nearest to the middle first. */
const NAME_SPOTS = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82];

export interface RoadNameSpot {
  position: LngLat;
  /** Degrees counterclockwise from east, or null where the name fits no stretch. */
  angle: number | null;
}

/**
 * The place for the name of one road, in pieces: on the road, as near to the
 * middle of its longest stretch as it runs straight for `needMeters`.
 */
export function placeOnRoad(pieces: Position[][], needMeters: number): RoadNameSpot | null {
  const lines = pieces.filter((piece) => piece.length > 1);
  if (lines.length === 0) return null;
  const [{ points, along }] = join(
    lines.map(
      (coordinates) => ({ properties: {}, geometry: { coordinates } }) as unknown as RoadFeature
    )
  );
  const length = along[along.length - 1];
  for (const spot of length >= needMeters ? NAME_SPOTS : []) {
    const middle = length * spot;
    const start = pointAt(points, along, middle - needMeters / 2);
    const end = pointAt(points, along, middle + needMeters / 2);
    const [dx, dy] = metersBetween(start, end);
    if (Math.hypot(dx, dy) < needMeters * MIN_STRAIGHTNESS) continue;
    return {
      position: pointAt(points, along, middle),
      angle: (Math.atan2(dy, dx) * 180) / Math.PI,
    };
  }
  return { position: pointAt(points, along, length / 2), angle: null };
}

/** Joins pieces that share an end point, longest result first. */
function join(pieces: RoadFeature[]): Stretch[] {
  const key = ([lng, lat]: LngLat) => `${lng},${lat}`;
  const lines = pieces.map((piece) => piece.geometry.coordinates as unknown as LngLat[]);
  const ending = new Map<string, number[]>();
  lines.forEach((line, i) => {
    for (const end of [key(line[0]), key(line[line.length - 1])]) {
      const there = ending.get(end);
      if (there) there.push(i);
      else ending.set(end, [i]);
    }
  });

  const used = new Set<number>();
  /** Extends `points` past its last one for as long as an unused piece starts there. */
  const extend = (points: LngLat[]) => {
    for (;;) {
      const end = key(points[points.length - 1]);
      const next = ending.get(end)?.find((i) => !used.has(i));
      if (next === undefined) return;
      used.add(next);
      const line = lines[next];
      const onward = key(line[0]) === end ? line : [...line].reverse();
      points.push(...onward.slice(1));
    }
  };

  const joined: Stretch[] = [];
  lines.forEach((line, i) => {
    if (used.has(i)) return;
    used.add(i);
    const points = [...line];
    extend(points);
    points.reverse();
    extend(points);
    points.reverse(); // back to the direction the first piece is mapped in
    const along = [0];
    for (let p = 1; p < points.length; p++) {
      along.push(along[p - 1] + Math.hypot(...metersBetween(points[p - 1], points[p])));
    }
    joined.push({ points, along, major: isMajorRoad(pieces[i].properties) });
  });
  return joined.sort((a, b) => b.along[b.along.length - 1] - a.along[a.along.length - 1]);
}

function metersBetween(from: LngLat, to: LngLat): [number, number] {
  const shrink = Math.cos((from[1] * Math.PI) / 180);
  return [(to[0] - from[0]) * METERS_PER_DEGREE * shrink, (to[1] - from[1]) * METERS_PER_DEGREE];
}

function pointAt(points: LngLat[], along: number[], meters: number): LngLat {
  let i = 1;
  while (i < along.length - 1 && along[i] < meters) i++;
  const span = along[i] - along[i - 1] || 1;
  const t = Math.min(1, Math.max(0, (meters - along[i - 1]) / span));
  const [a, b] = [points[i - 1], points[i]];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * The angle on screen to write at so that text runs along a road and reads left
 * to right, on a map turned by `bearing` and leaned back by `pitch`: a road
 * leading away from the viewer is foreshortened, and so runs flatter.
 */
export function uprightAngle(along: number, bearing: number, pitch = 0): number {
  const turned = ((along + bearing) * Math.PI) / 180;
  const away = Math.sin(turned) * Math.cos((pitch * Math.PI) / 180);
  const onScreen = (Math.atan2(away, Math.cos(turned)) * 180) / Math.PI;
  if (onScreen > 90) return onScreen - 180;
  return onScreen < -90 ? onScreen + 180 : onScreen;
}
