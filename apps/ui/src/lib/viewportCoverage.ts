import type { BoundingBox } from "@moveet/shared-types";

/**
 * The area of the map the simulator is asked to report vehicles in: more than is
 * on screen, so that a pan does not outrun it, and the same one for as long as it
 * will do, so that a pan does not ask anew every frame.
 */

/** How far the area reaches past each edge of the screen, in screens. */
const MARGIN = 0.5;
/** It is renewed when the screen comes closer than this to its edge, in screens. */
const MIN_MARGIN = 0.2;
/** Or when it has become this many times too wide, after zooming in. */
const MAX_EXCESS = 3;

function widen(view: BoundingBox, share: number): BoundingBox {
  const lat = (view.maxLat - view.minLat) * share;
  const lng = (view.maxLng - view.minLng) * share;
  return {
    minLat: Math.max(-90, view.minLat - lat),
    maxLat: Math.min(90, view.maxLat + lat),
    minLng: Math.max(-180, view.minLng - lng),
    maxLng: Math.min(180, view.maxLng + lng),
  };
}

function contains(outer: BoundingBox, inner: BoundingBox): boolean {
  return (
    outer.minLat <= inner.minLat &&
    outer.maxLat >= inner.maxLat &&
    outer.minLng <= inner.minLng &&
    outer.maxLng >= inner.maxLng
  );
}

/** The area to ask for with `view` on screen: `current` itself while that will do. */
export function nextCoverage(
  current: BoundingBox | null,
  view: BoundingBox | null
): BoundingBox | null {
  if (!view) return null;
  if (current && contains(current, widen(view, MIN_MARGIN))) {
    const fits = (view.maxLng - view.minLng) * (1 + 2 * MARGIN) * MAX_EXCESS;
    if (current.maxLng - current.minLng <= fits) return current;
  }
  return widen(view, MARGIN);
}
