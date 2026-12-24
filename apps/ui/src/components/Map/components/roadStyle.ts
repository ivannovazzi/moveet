/**
 * How roads are drawn, by OSM `highway` class and the tags that say more.
 *
 * Widths are metres on the ground, so a road grows with the map like everything
 * standing on it. Further out, where metres come to nothing, each class holds
 * at a width in pixels that keeps the important roads apart from the rest.
 */
import type { RoadNetwork } from "@/types";

export type RoadProperties = RoadNetwork["features"][number]["properties"];

/** Drawn above the minor roads, and kept when those are dropped from a far-out view. */
export const MAJOR_HIGHWAY_CLASSES: ReadonlySet<string> = new Set([
  "motorway",
  "motorway_link",
  "trunk",
  "trunk_link",
  "primary",
  "primary_link",
  "secondary",
  "secondary_link",
]);

/** The four steps of the road colour. */
export type RoadTier = "minor" | "street" | "major" | "highway";

interface RoadClass {
  /** Order of importance: a higher one is drawn over a lower one. */
  rank: number;
  tier: RoadTier;
  /** One lane, and what lies outside the lanes on both sides together, metres. */
  lane: number;
  verge: number;
  /** Least width in pixels at `MIN_PX_ZOOM`. */
  minPx: number;
}

const CLASSES: Record<string, RoadClass> = {
  motorway: { rank: 7, tier: "highway", lane: 3.7, verge: 3, minPx: 5 },
  trunk: { rank: 6, tier: "highway", lane: 3.6, verge: 2.4, minPx: 4.6 },
  primary: { rank: 5, tier: "major", lane: 3.5, verge: 2, minPx: 4 },
  secondary: { rank: 4, tier: "major", lane: 3.4, verge: 1.6, minPx: 3.4 },
  tertiary: { rank: 3, tier: "street", lane: 3.3, verge: 1.2, minPx: 2.6 },
  unclassified: { rank: 2, tier: "minor", lane: 3.2, verge: 0.8, minPx: 1.9 },
  residential: { rank: 2, tier: "minor", lane: 3.1, verge: 0.8, minPx: 1.8 },
  living_street: { rank: 1, tier: "minor", lane: 2.9, verge: 0.6, minPx: 1.6 },
  service: { rank: 0, tier: "minor", lane: 2.6, verge: 0.4, minPx: 1.3 },
};
const DEFAULT_CLASS = CLASSES.living_street;

/** Zoom at which `minPx` holds, and how much it grows per level. */
export const MIN_PX_ZOOM = 14;
export const MIN_PX_GROWTH = 1.32;

/** Widest a `width` or `lanes` tag is believed. */
const MAX_WIDTH_M = 40;
const MAX_LANES = 8;

const isLink = (highway: string | undefined) => highway?.endsWith("_link") ?? false;

function classOf(highway: string | undefined): RoadClass {
  return CLASSES[(highway ?? "").replace("_link", "")] ?? DEFAULT_CLASS;
}

/** Where a road stands among others. A link ranks just under its class. */
export function roadRank({ highway }: RoadProperties): number {
  return classOf(highway).rank - (isLink(highway) ? 0.5 : 0);
}

export function roadTier({ highway }: RoadProperties): RoadTier {
  return classOf(highway).tier;
}

/** Whether traffic has the whole width of a road to itself, by the tags the simulator goes by. */
export function isOneWay({ oneway, junction }: RoadProperties): boolean {
  return junction === "roundabout" || ONE_WAY.has(oneway ?? "");
}
const ONE_WAY: ReadonlySet<string> = new Set(["yes", "1", "true", "-1", "reverse"]);

/** Lanes of the drawn line, both directions together. */
export function roadLanes(properties: RoadProperties): number {
  const tagged = Number.parseInt(properties.lanes ?? "", 10);
  if (tagged > 0) return Math.min(tagged, MAX_LANES);
  if (!isOneWay(properties)) return 2;
  return !isLink(properties.highway) && classOf(properties.highway).rank >= 4 ? 2 : 1;
}

/** Whether the lanes are painted on the road: the larger ones, and any with a lane count. */
export function hasLaneMarkings(properties: RoadProperties): boolean {
  if (UNPAVED.has(properties.surface ?? "")) return false;
  return properties.lanes !== undefined || classOf(properties.highway).rank >= 3;
}
const UNPAVED: ReadonlySet<string> = new Set([
  "unpaved",
  "dirt",
  "ground",
  "compacted",
  "gravel",
  "fine_gravel",
]);

export function roadWidthMeters(properties: RoadProperties): number {
  const tagged = Number.parseFloat(properties.width ?? "");
  if (tagged > 0) return Math.min(tagged, MAX_WIDTH_M);
  const { lane, verge } = classOf(properties.highway);
  // One lane alone is as wide as the vehicles that have to get past each other.
  return Math.max(1.4, roadLanes(properties)) * lane + verge;
}

export function roadMinPixels(properties: RoadProperties): number {
  const share = isLink(properties.highway) || isOneWay(properties) ? 0.75 : 1;
  return classOf(properties.highway).minPx * share;
}

/** On a bridge, in a tunnel, or on the ground. */
export type RoadLevel = "tunnel" | "ground" | "bridge";

export function roadLevel({ bridge, tunnel }: RoadProperties): RoadLevel {
  if (bridge !== undefined && bridge !== "no") return "bridge";
  // A passage through a building or under a roof is still a street.
  return tunnel === "yes" ? "tunnel" : "ground";
}

export function isMajorRoad(properties: { highway?: string; type?: string }): boolean {
  return properties.type === "highway" || MAJOR_HIGHWAY_CLASSES.has(properties.highway ?? "");
}
