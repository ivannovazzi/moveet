// Pure viewport-culling + zoom-LOD helpers for the road PathLayers.
//
// A large city network can be ~160k LineString features. Binding the full
// arrays as PathLayer.data forces deck.gl to keep all geometry resident and
// re-tessellate on changes, which saturates GPU/CPU on every pan/zoom. We
// instead bind only the features that (a) intersect the current viewport plus
// a margin and (b) survive the zoom level-of-detail filter. The logic here is
// kept dependency-free and side-effect-free so it can be unit tested directly.
import type { RoadNetwork } from "@/types";
import { MAJOR_HIGHWAY_CLASSES } from "./roadStyle";

type RoadFeature = RoadNetwork["features"][number];

/** Axis-aligned bounds of one feature: [minLng, minLat, maxLng, maxLat]. */
export type FeatureBounds = [number, number, number, number];

/** Viewport bbox as exposed by useMapContext().getBoundingBox(): [[w,s],[e,n]]. */
export type ViewportBox = [[number, number], [number, number]];

/**
 * Fraction of the viewport span added as a margin on every side before
 * culling, so roads just off-screen are already bound when the user pans into
 * them. Matches the vehicle layer's 25% margin for consistent behaviour.
 */
export const CULL_MARGIN = 0.25;

/**
 * Below this zoom the network is so dense on screen that minor classes are
 * visual noise and a tessellation tax, so we render only the major arterials
 * (see MAJOR_HIGHWAY_CLASSES). At or above it, every class is rendered, so a
 * fully zoomed-in view never drops a road.
 */
export const LOD_MIN_ZOOM_FOR_MINOR_ROADS = 13;

/** A network that fits on screen from this zoom on covers a district, not a metropolis. */
const SMALL_NETWORK_FIT_ZOOM = 12;

/**
 * The zoom from which this network's minor roads are drawn, given the zoom it
 * fits the screen at (null while that is unknown).
 *
 * The threshold above was chosen for a metropolis. A small network is fitted
 * close to it and dropped below it by one step out, although it has few roads:
 * its minor roads disappeared and their vehicles drove on nothing. So a small
 * network keeps all its roads, and a large one gets them two levels in from the
 * fitted view when that comes sooner.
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

/** True when the zoom level is high enough that minor road classes render. */
export function shouldRenderMinorRoads(
  zoom: number,
  minorFrom: number = LOD_MIN_ZOOM_FOR_MINOR_ROADS
): boolean {
  return zoom >= minorFrom;
}

/** True when this feature passes the zoom LOD filter (major always; minor only zoomed in). */
function passesLod(feature: RoadFeature, renderMinor: boolean): boolean {
  if (renderMinor) return true;
  const cls = feature.properties.highway;
  return cls !== undefined && MAJOR_HIGHWAY_CLASSES.has(cls);
}

/**
 * Returns the subset of `features` that should be bound to a PathLayer at the
 * given viewport + zoom: those whose precomputed bounds intersect the viewport
 * (expanded by CULL_MARGIN) and that survive the zoom LOD filter.
 *
 * A degenerate viewport (zero/negative span, e.g. before the first layout)
 * disables culling and returns the LOD-filtered full set so nothing is hidden.
 * With nothing to drop it returns `features` itself: deck.gl uploads the roads
 * again for every new array.
 *
 * `bounds[i]` must correspond to `features[i]` (see computeFeatureBounds).
 */
export function cullRoadFeatures(
  features: readonly RoadFeature[],
  bounds: readonly FeatureBounds[],
  viewport: ViewportBox,
  zoom: number,
  margin: number = CULL_MARGIN,
  minorFrom: number = LOD_MIN_ZOOM_FOR_MINOR_ROADS
): readonly RoadFeature[] {
  const renderMinor = shouldRenderMinorRoads(zoom, minorFrom);
  const [[west, south], [east, north]] = viewport;

  const spanLng = east - west;
  const spanLat = north - south;
  const cullEnabled = spanLng > 1e-9 && spanLat > 1e-9;

  const marginLng = spanLng * margin;
  const marginLat = spanLat * margin;
  const minLng = west - marginLng;
  const maxLng = east + marginLng;
  const minLat = south - marginLat;
  const maxLat = north + marginLat;

  const out: RoadFeature[] = [];
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    if (!passesLod(f, renderMinor)) continue;
    if (cullEnabled) {
      const [fMinLng, fMinLat, fMaxLng, fMaxLat] = bounds[i];
      // Reject when the feature bbox is entirely outside the padded viewport.
      if (fMaxLng < minLng || fMinLng > maxLng || fMaxLat < minLat || fMinLat > maxLat) {
        continue;
      }
    }
    out.push(f);
  }
  return out.length === features.length ? features : out;
}
