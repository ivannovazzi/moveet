/**
 * How roads are drawn, by OSM `highway` class.
 *
 * Widths are metres on the ground, so a road grows with the map like everything
 * standing on it. They are a little wider than a carriageway: vehicles are drawn
 * larger than life so they can be seen, and still have to fit on their road.
 */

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

const ROAD_WIDTH_M: Record<string, number> = {
  motorway: 16,
  motorway_link: 9,
  trunk: 14,
  trunk_link: 9,
  primary: 13,
  primary_link: 9,
  secondary: 12,
  secondary_link: 9,
  tertiary: 10,
  tertiary_link: 8,
  residential: 9,
  unclassified: 9,
  living_street: 8,
  service: 6,
};
const DEFAULT_ROAD_WIDTH_M = 8;

/** Far out, where metres come to nothing, roads hold at these widths. */
export const MINOR_ROAD_MIN_PX = 1.25;
export const MAJOR_ROAD_MIN_PX = 2;

export function roadWidthMeters(highway: string | undefined): number {
  return ROAD_WIDTH_M[highway ?? ""] ?? DEFAULT_ROAD_WIDTH_M;
}

export function isMajorRoad(properties: { highway?: string; type?: string }): boolean {
  return properties.type === "highway" || MAJOR_HIGHWAY_CLASSES.has(properties.highway ?? "");
}

type RGBA = [number, number, number, number];

/**
 * `color` at `opacity` over `ground`, as an opaque colour. A road crossing
 * itself or another in a see-through colour shows a darker patch at every
 * junction, which a wide road makes plain.
 */
export function flatten(color: RGBA, ground: RGBA, opacity: number): RGBA {
  const mix = (i: number) => Math.round(ground[i] + (color[i] - ground[i]) * opacity);
  return [mix(0), mix(1), mix(2), 255];
}
