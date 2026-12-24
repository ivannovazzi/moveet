/** [latitude, longitude] in degrees. */
export type LatLng = [number, number];

const METERS_PER_DEGREE = 111_320;

/** Most corners a simplified path keeps. */
export const MAX_CORNERS = 8;
/** Most points worth collecting before a path is simplified. */
export const MAX_RAW_CORNERS = 64;

/** A path may leave the road by this much, m, and by this share of its length. */
const MIN_TOLERANCE_M = 0.3;
const TOLERANCE_SHARE = 1 / 300;

/**
 * The points of `via` worth keeping between `from` and `to`: those a line drawn
 * without them would visibly cut. Takes the one furthest from the line first and
 * stops when none is far enough off, or at {@link MAX_CORNERS}.
 */
export function simplifyPath(from: LatLng, via: readonly LatLng[], to: LatLng): LatLng[] {
  const kx = METERS_PER_DEGREE * Math.cos((from[0] * Math.PI) / 180);
  const points = [from, ...via, to];
  const x = points.map((p) => (p[1] - from[1]) * kx);
  const y = points.map((p) => (p[0] - from[0]) * METERS_PER_DEGREE);
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]);
  const tolerance = Math.max(MIN_TOLERANCE_M, length * TOLERANCE_SHARE);

  const kept = [0, points.length - 1];
  while (kept.length < MAX_CORNERS + 2) {
    let furthest = -1;
    let distance = tolerance;
    let after = 0;
    for (let k = 1; k < kept.length; k++) {
      for (let i = kept[k - 1] + 1; i < kept[k]; i++) {
        const d = distanceToSegment(x, y, i, kept[k - 1], kept[k]);
        if (d > distance) {
          furthest = i;
          distance = d;
          after = k;
        }
      }
    }
    if (furthest < 0) break;
    kept.splice(after, 0, furthest);
  }
  return kept.slice(1, -1).map((i) => points[i]);
}

/** Distance of point `i` from the line between points `a` and `b`. */
function distanceToSegment(x: number[], y: number[], i: number, a: number, b: number): number {
  const dx = x[b] - x[a];
  const dy = y[b] - y[a];
  const lengthSquared = dx * dx + dy * dy;
  const along = lengthSquared === 0 ? 0 : ((x[i] - x[a]) * dx + (y[i] - y[a]) * dy) / lengthSquared;
  const t = Math.max(0, Math.min(1, along));
  return Math.hypot(x[i] - x[a] - t * dx, y[i] - y[a] - t * dy);
}
