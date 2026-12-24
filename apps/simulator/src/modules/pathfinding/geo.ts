/**
 * Straight-line geometry for the A* heuristic, without trigonometry per lookup.
 *
 * The great-circle distance between two points is never shorter than the chord
 * through the sphere, and at city scale the two are equal to within a few parts
 * in a billion. So the heuristic uses the chord, which costs one square root
 * once every node has a position in 3D. It is still a lower bound on the road
 * distance. Every A* implementation goes through these two functions, so their
 * heuristics agree to the last bit.
 */

/** Mean Earth radius (km), as used for every edge length. */
export const EARTH_RADIUS_KM = 6371;

/**
 * The point at `lat`, `lon` (degrees) on a sphere of the given radius. A radius
 * of `EARTH_RADIUS_KM / maxSpeedKmh` measures distance in hours at that speed.
 */
export function spherePoint(lat: number, lon: number, radius: number): [number, number, number] {
  const phi = (lat * Math.PI) / 180;
  const lambda = (lon * Math.PI) / 180;
  const ring = radius * Math.cos(phi);
  return [ring * Math.cos(lambda), ring * Math.sin(lambda), radius * Math.sin(phi)];
}

/** Straight-line distance between two points given their coordinate differences. */
export function chord(dx: number, dy: number, dz: number): number {
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}
