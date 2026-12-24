/**
 * How wide a road is and where its lanes are, by OSM `highway` class and tags.
 *
 * Shared, because the map paints the lanes and the simulator says in which of
 * them each vehicle is (`VehicleDTO.laneOffset`).
 */

/** OSM tags of a road, as they are in the map's data. */
export interface RoadTags {
  highway?: string;
  lanes?: string;
  width?: string;
  oneway?: string;
  junction?: string;
}

/** One lane, and what lies outside the lanes on both sides together, metres. */
const CLASSES: Record<string, { lane: number; verge: number }> = {
  motorway: { lane: 3.7, verge: 3 },
  trunk: { lane: 3.6, verge: 2.4 },
  primary: { lane: 3.5, verge: 2 },
  secondary: { lane: 3.4, verge: 1.6 },
  tertiary: { lane: 3.3, verge: 1.2 },
  unclassified: { lane: 3.2, verge: 0.8 },
  residential: { lane: 3.1, verge: 0.8 },
  living_street: { lane: 2.9, verge: 0.6 },
  service: { lane: 2.6, verge: 0.4 },
};
/** One-way roads of these classes have two lanes where the data does not say. */
const TWO_LANES: ReadonlySet<string> = new Set(["motorway", "trunk", "primary", "secondary"]);
const ONE_WAY: ReadonlySet<string> = new Set(["yes", "1", "true", "-1", "reverse"]);

/** Widest a `width` or `lanes` tag is believed. */
const MAX_WIDTH_M = 40;
const MAX_LANES = 8;

/** Whether traffic has the whole width of a road to itself, by the tags the simulator goes by. */
export function isOneWay({ oneway, junction }: RoadTags): boolean {
  return junction === "roundabout" || ONE_WAY.has(oneway ?? "");
}

/** Lanes of the road, both directions together. */
export function roadLanes(tags: RoadTags): number {
  const tagged = Number.parseInt(tags.lanes ?? "", 10);
  if (tagged > 0) return Math.min(tagged, MAX_LANES);
  if (!isOneWay(tags)) return 2;
  return TWO_LANES.has(tags.highway ?? "") ? 2 : 1;
}

export function roadWidthMeters(tags: RoadTags): number {
  const tagged = Number.parseFloat(tags.width ?? "");
  if (tagged > 0) return Math.min(tagged, MAX_WIDTH_M);
  const { lane, verge } =
    CLASSES[(tags.highway ?? "").replace("_link", "")] ?? CLASSES.living_street;
  // One lane alone is as wide as the vehicles that have to get past each other.
  return Math.max(1.4, roadLanes(tags)) * lane + verge;
}

/**
 * How far the middle of a lane is from the middle of the road, metres towards the
 * driving side. Lanes count from 0 at the kerb, for each direction on its own.
 */
export function laneMiddleMeters(
  road: { widthMeters: number; lanes: number; isOneWay: boolean },
  lane: number
): number {
  // Two directions share a road with one lane between them, half each.
  const lanes = road.isOneWay ? road.lanes : Math.max(2, road.lanes);
  const mine = road.isOneWay ? lanes : Math.floor(lanes / 2);
  return (lanes / 2 - Math.min(lane, mine - 1) - 0.5) * laneWidthMeters(road.widthMeters, lanes);
}

/** Width of one lane. All of them together lie in the middle of the road. */
export function laneWidthMeters(roadWidth: number, lanes: number): number {
  return (roadWidth - (roadWidth > 8 ? 1 : 0.6)) / lanes;
}
