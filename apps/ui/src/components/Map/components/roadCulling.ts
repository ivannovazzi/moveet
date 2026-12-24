// Which roads are near the view, and from where on in full detail. Kept free of
// dependencies and side effects so it can be tested directly.
//
// A large city network can be ~160k LineString features. Bound whole, they
// would saturate GPU and CPU on every pan and zoom, so only those around the
// view are (see `cullRegion`), and from far out the minor ones in a coarse form
// (see `roadsByLevel`).
import type { RoadNetwork } from "@/types";

type RoadFeature = RoadNetwork["features"][number];

/** Axis-aligned bounds of one feature: [minLng, minLat, maxLng, maxLat]. */
export type FeatureBounds = [number, number, number, number];

/** Viewport bbox as exposed by useMapContext().getBoundingBox(): [[w,s],[e,n]]. */
export type ViewportBox = [[number, number], [number, number]];

/**
 * Below this zoom the minor classes are drawn coarse and faint: there are tens
 * of thousands of them in a metropolis. They are never left out, or the vehicles
 * on them drive across nothing.
 */
export const LOD_MIN_ZOOM_FOR_MINOR_ROADS = 13;

/** A network that fits on screen from this zoom on covers a district, not a metropolis. */
const SMALL_NETWORK_FIT_ZOOM = 12;

/**
 * The zoom from which this network's minor roads are drawn in full, given the
 * zoom it fits the screen at (null while that is unknown).
 *
 * The threshold above was chosen for a metropolis. A small network has few
 * roads and is fitted close to it, so it shows them all at every zoom, and a
 * large one from two levels in from the fitted view when that comes sooner.
 */
export function minorRoadZoom(fittedZoom: number | null): number {
  if (fittedZoom === null) return LOD_MIN_ZOOM_FOR_MINOR_ROADS;
  // The camera stops one level out from the fitted view; half a level more is slack.
  const from = fittedZoom >= SMALL_NETWORK_FIT_ZOOM ? fittedZoom - 1.5 : fittedZoom + 2;
  return Math.min(LOD_MIN_ZOOM_FOR_MINOR_ROADS, from);
}

/** Precompute the axis-aligned bounds of every feature once per network load. */
export function computeFeatureBounds(features: readonly RoadFeature[]): FeatureBounds[] {
  const out: FeatureBounds[] = new Array(features.length);
  for (let i = 0; i < features.length; i++) {
    const coords = features[i].geometry.coordinates;
    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;
    for (const [lng, lat] of coords) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    out[i] = [minLng, minLat, maxLng, maxLat];
  }
  return out;
}

/**
 * The features whose bounds touch `box`. A box without extent (before the first
 * layout) keeps them all, and so does one around the whole network: then it is
 * `features` itself, as deck.gl uploads the roads again for every new array.
 *
 * `bounds[i]` must correspond to `features[i]` (see computeFeatureBounds).
 */
export function cullRoadFeatures(
  features: readonly RoadFeature[],
  bounds: readonly FeatureBounds[],
  [[west, south], [east, north]]: ViewportBox
): readonly RoadFeature[] {
  if (east - west <= 1e-9 || north - south <= 1e-9) return features;
  const out = features.filter((_, i) => {
    const [minLng, minLat, maxLng, maxLat] = bounds[i];
    return maxLng >= west && minLng <= east && maxLat >= south && minLat <= north;
  });
  return out.length === features.length ? features : out;
}
