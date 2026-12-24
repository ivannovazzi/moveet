/**
 * Which roads are bound to the GPU.
 *
 * Binding a new set tessellates and uploads all of it, so the set covers a good
 * margin around the view and stays while the view moves inside it. It used to
 * be cut afresh eight times a second for as long as the map was panned.
 */
import type { ViewportBox } from "./roadCulling";

export interface CullRegion {
  box: ViewportBox;
  zoom: number;
  /** Minor roads are bound. */
  minor: boolean;
  /** Close enough for lane markings, which need the junctions. */
  detail: boolean;
}

/** Share of the view added on every side. */
const MARGIN = 0.4;
/** Zoomed in this far, the set holds many more roads than the view needs. */
const TOO_LARGE_AFTER = 1.25;

export function nextCullRegion(
  prev: CullRegion | null,
  view: ViewportBox | null,
  zoom: number,
  minorFrom: number,
  detailFrom: number
): CullRegion | null {
  if (!view) return prev;
  const [[west, south], [east, north]] = view;
  const minor = zoom >= minorFrom;
  const detail = zoom >= detailFrom;
  if (prev && prev.minor === minor && prev.detail === detail) {
    const [[left, bottom], [right, top]] = prev.box;
    const inside = west >= left && east <= right && south >= bottom && north <= top;
    if (inside && zoom < prev.zoom + TOO_LARGE_AFTER) return prev;
  }
  const lng = (east - west) * MARGIN;
  const lat = (north - south) * MARGIN;
  return {
    box: [
      [west - lng, south - lat],
      [east + lng, north + lat],
    ],
    zoom,
    minor,
    detail,
  };
}
