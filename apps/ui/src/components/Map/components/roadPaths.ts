/**
 * The roads as the map draws them: one entry per road with its measures, the
 * least important first, and what the lane markings need to know about the
 * junctions along each.
 */
import type { RoadNetwork } from "@/types";
import {
  hasLaneMarkings,
  isOneWay,
  roadLanes,
  roadLevel,
  roadMinPixels,
  roadRank,
  roadTier,
  roadWidthMeters,
  type RoadLevel,
  type RoadTier,
} from "./roadStyle";

type RoadFeature = RoadNetwork["features"][number];

export interface DrawnRoad {
  path: [number, number][];
  rank: number;
  tier: RoadTier;
  width: number;
  minPx: number;
  /** Painted lanes; 0 for a road without markings. */
  lanes: number;
  oneWay: boolean;
}

export const ROAD_LEVELS: readonly RoadLevel[] = ["tunnel", "ground", "bridge"];

function drawnRoad({ geometry, properties }: RoadFeature): DrawnRoad {
  return {
    path: geometry.coordinates as [number, number][],
    rank: roadRank(properties),
    tier: roadTier(properties),
    width: roadWidthMeters(properties),
    minPx: roadMinPixels(properties),
    lanes: hasLaneMarkings(properties) ? roadLanes(properties) : 0,
    oneWay: isOneWay(properties),
  };
}

const METERS_PER_DEGREE = 111_320;

/** Across a city, minor roads are drawn with bends no smaller than this, metres. */
const FAR_STEP_M = 40;

/**
 * `path` with only the points that are `FAR_STEP_M` apart, and its end. Empty for
 * a road shorter than that: at the zoom this is for it covers less than a pixel.
 */
export function coarsePath(path: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  if (path.length < 2) return out;
  const lngMeters = METERS_PER_DEGREE * Math.cos((path[0][1] * Math.PI) / 180);
  let last = path[0];
  let way = 0;
  out.push(last);
  for (let i = 1; i < path.length; i++) {
    const step = Math.hypot(
      (path[i][0] - last[0]) * lngMeters,
      (path[i][1] - last[1]) * METERS_PER_DEGREE
    );
    if (step < FAR_STEP_M && i < path.length - 1) continue;
    way += step;
    last = path[i];
    out.push(last);
  }
  return way < FAR_STEP_M ? [] : out;
}

const nearCache = new WeakMap<RoadFeature, DrawnRoad>();
const farCache = new WeakMap<RoadFeature, DrawnRoad>();

/**
 * `features` by level, each sorted so that the more important road lies on top.
 * From `far` out the minor roads, which are most of a network, are coarse ones.
 */
export function roadsByLevel(
  features: readonly RoadFeature[],
  far = false
): Record<RoadLevel, DrawnRoad[]> {
  const levels: Record<RoadLevel, DrawnRoad[]> = { tunnel: [], ground: [], bridge: [] };
  const cache = far ? farCache : nearCache;
  for (const feature of features) {
    let road = cache.get(feature);
    if (!road) {
      road = drawnRoad(feature);
      if (far && road.tier === "minor") road.path = coarsePath(road.path);
      cache.set(feature, road);
    }
    if (road.path.length > 1) levels[roadLevel(feature.properties)].push(road);
  }
  for (const level of ROAD_LEVELS) levels[level].sort((a, b) => a.rank - b.rank);
  return levels;
}

/** Two points closer than this are one junction, degrees (about 3 cm). */
const NODE_SIZE = 3e-7;
const nodeKey = ([lng, lat]: readonly [number, number]) =>
  Math.round((lng + 180) / NODE_SIZE) * 2 ** 21 + (Math.round((lat + 90) / NODE_SIZE) % 2 ** 21);

/** What meets in a point: how many road ends, and the most important among them. */
interface Node {
  ends: number;
  rank: number;
  /** How many of the ends belong to a road of `rank`. */
  top: number;
  /** The two widest of the roads, metres. */
  widest: number;
  second: number;
}

/** Share of the narrower road's half width that a wider one ending on it reaches in. */
const CAP_REACH = 0.45;

/** Finds the points where a road is cut by one as important as itself, or more. */
export class Junctions {
  private nodes = new Map<number, Node>();

  constructor(roads: Iterable<DrawnRoad>) {
    for (const { path, rank, width } of roads) {
      const last = path.length - 1;
      for (let i = 0; i <= last; i++) {
        const ends = i === 0 || i === last ? 1 : 2;
        const key = nodeKey(path[i]);
        const node = this.nodes.get(key);
        if (!node) {
          this.nodes.set(key, { ends, rank, top: ends, widest: width, second: 0 });
          continue;
        }
        node.ends += ends;
        if (rank === node.rank) node.top += ends;
        else if (rank > node.rank) {
          node.rank = rank;
          node.top = ends;
        }
        if (width > node.widest) {
          node.second = node.widest;
          node.widest = width;
        } else if (width > node.second) node.second = width;
      }
    }
  }

  /**
   * A side street does not interrupt the road it leaves, and two pieces of one
   * road that meet end to end are not a junction.
   */
  cuts(point: readonly [number, number], rank: number): boolean {
    const node = this.nodes.get(nodeKey(point));
    if (!node || node.ends < 3) return false;
    return node.rank > rank || node.top >= 3;
  }

  /**
   * How much of the round end of a road to take off where it ends in `point`,
   * 0 to 1. Round ends fill the corners between roads of one width, but a wide
   * road that ends on a narrow one would bulge out on its far side.
   */
  capCut(point: readonly [number, number], width: number): number {
    const node = this.nodes.get(nodeKey(point));
    if (!node || node.second === 0 || width < node.widest || node.second >= width) return 0;
    return 1 - (CAP_REACH * node.second) / width;
  }
}

/** Stands for "no junction this way". */
const FAR = 1e5;

/** Numbers per point in `roadMeasures`. */
export const MEASURES = 4;

/**
 * Per point of the road: the way in metres from its start, from the last
 * junction and to the next one, and what to take off the round ends. The layer
 * draws a segment from each point on, so all but the first are for the stretch
 * just after it. The last number holds two: the start's cut in 255ths before the
 * decimal point, and the end's after it.
 */
export function roadMeasures({ path, rank, width }: DrawnRoad, junctions: Junctions): Float32Array {
  const count = path.length;
  const out = new Float32Array(count * MEASURES);
  if (count === 0) return out;
  const lngMeters = METERS_PER_DEGREE * Math.cos((path[0][1] * Math.PI) / 180);
  let along = 0;
  let since = FAR;
  for (let i = 0; i < count; i++) {
    if (i > 0) {
      const step = Math.hypot(
        (path[i][0] - path[i - 1][0]) * lngMeters,
        (path[i][1] - path[i - 1][1]) * METERS_PER_DEGREE
      );
      along += step;
      since += step;
    }
    if (junctions.cuts(path[i], rank)) since = 0;
    out[i * MEASURES] = along;
    out[i * MEASURES + 1] = Math.min(since, FAR);
  }
  let next = FAR;
  for (let i = count - 1; i >= 0; i--) {
    out[i * MEASURES + 2] = Math.min(next, FAR);
    if (junctions.cuts(path[i], rank)) next = 0;
    if (i > 0) next += out[i * MEASURES] - out[(i - 1) * MEASURES];
  }
  if (count > 1) {
    out[3] = Math.round(junctions.capCut(path[0], width) * 255);
    out[(count - 2) * MEASURES + 3] += junctions.capCut(path[count - 1], width) * 0.99;
  }
  return out;
}
