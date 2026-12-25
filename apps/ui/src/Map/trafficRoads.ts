/**
 * What the traffic colours draw: which roads at which zoom, how wide, and where
 * on the road.
 */
import type { TrafficLevel, TrafficRoad, TrafficSnapshot } from "@moveet/shared-types";
import { isOneWay, roadWidthMeters } from "@/components/Map/components/roadStyle";
import type { RoadNetwork } from "@/types";

/** The levels that are drawn, best first. The legend lists the same. */
export const TRAFFIC_LEVELS = [
  { level: 1, label: "Free flow", token: "var(--color-traffic-free)" },
  { level: 2, label: "Slow", token: "var(--color-traffic-slow)" },
  { level: 3, label: "Heavy", token: "var(--color-traffic-heavy)" },
  { level: 4, label: "Jammed", token: "var(--color-traffic-jam)" },
] as const satisfies ReadonlyArray<{
  level: TrafficLevel;
  label: string;
  token: string;
}>;

/** A road an incident closes: bands of two colours, like a barrier. The legend has it last. */
export const TRAFFIC_CLOSED = {
  level: 5,
  label: "Closed",
  token: "var(--color-traffic-closed)",
  gapToken: "var(--color-traffic-closed-gap)",
} as const satisfies { level: TrafficLevel; label: string; token: string; gapToken: string };

/** The zoom from which a class of road is coloured; links go with their road. */
const FROM_ZOOM: Record<string, number> = {
  motorway: 0,
  trunk: 0,
  primary: 0,
  secondary: 11.5,
  tertiary: 13,
};
/** Small roads have a colour only while they are slow or closed, and only from here on. */
export const SMALL_ROADS_FROM_ZOOM = 14;

/** The zooms at which more roads get their colours. */
export const TRAFFIC_ZOOMS = [0, 11.5, 13, SMALL_ROADS_FROM_ZOOM] as const;

export function trafficFromZoom(highway: string | undefined): number {
  return FROM_ZOOM[(highway ?? "").replace("_link", "")] ?? SMALL_ROADS_FROM_ZOOM;
}

/**
 * Width of the colour as a share of the road's. It grows with the level, so a
 * jam stands out without its colour too. Each half of a two-way road holds one.
 */
const WIDTH_SHARE: Record<TrafficLevel, number> = {
  0: 0,
  1: 0.26,
  2: 0.32,
  3: 0.37,
  4: 0.42,
  5: 0.42,
};
/** One direction has the road to itself. */
const ONE_WAY_SCALE = 1.5;
/** Middle of each half, as a share of the road's width from its middle. */
const HALF_MIDDLE = 0.25;

/** Between these zooms the two directions part; further out they share one line. */
const LANES_PART_FROM_ZOOM = 14.25;
const LANES_PARTED_AT_ZOOM = 15.25;

/** How far the two directions of a road are apart at a zoom, 0 to 1 in tenths. */
export function laneSpread(zoom: number): number {
  const share = (zoom - LANES_PART_FROM_ZOOM) / (LANES_PARTED_AT_ZOOM - LANES_PART_FROM_ZOOM);
  return Math.round(Math.min(1, Math.max(0, share)) * 10) / 10;
}

/** Between these zooms the colour gives way to the lanes, once those can be told apart. */
const LANES_SHOW_FROM_ZOOM = 16.5;
const LANES_SHOWN_AT_ZOOM = 18.5;
const CLOSE_WIDTH = 0.45;

/** What the width of the colour is scaled by at a zoom, in twentieths. */
export function colorScale(zoom: number): number {
  const share = (zoom - LANES_SHOW_FROM_ZOOM) / (LANES_SHOWN_AT_ZOOM - LANES_SHOW_FROM_ZOOM);
  const scale = 1 - (1 - CLOSE_WIDTH) * Math.min(1, Math.max(0, share));
  return Math.round(scale * 20) / 20;
}

/** One piece of road to draw. */
export interface TrafficLine {
  path: [number, number][];
  level: TrafficLevel;
  widthMeters: number;
  /** To the driving side, in line widths; positive is to the right. */
  offset: number;
  /** Drawn from this zoom on. */
  fromZoom: number;
}

/** The line for a piece of road, or null if the network has no such piece. */
export function trafficLine(
  [way, from, to, level]: TrafficRoad,
  features: RoadNetwork["features"],
  driveSide: TrafficSnapshot["driveSide"]
): TrafficLine | null {
  const feature = features[way];
  const coordinates = feature?.geometry.coordinates as [number, number][] | undefined;
  if (!coordinates || Math.max(from, to) >= coordinates.length) return null;
  const path = coordinates.slice(Math.min(from, to), Math.max(from, to) + 1);
  if (from > to) path.reverse();

  const { highway } = feature.properties;
  const oneWay = isOneWay(feature.properties);
  const share = WIDTH_SHARE[level] * (oneWay ? ONE_WAY_SCALE : 1);
  const road = roadWidthMeters(feature.properties);
  // Many lanes make a road wide, not its colour: that is a line, not a carpet.
  const widthMeters = Math.min(road, roadWidthMeters({ highway })) * share;
  const toRight = oneWay ? 0 : (HALF_MIDDLE * road) / widthMeters;
  return {
    path,
    level,
    widthMeters,
    offset: driveSide === "right" ? toRight : -toRight,
    fromZoom: trafficFromZoom(highway),
  };
}
