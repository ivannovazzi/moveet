import { controlsRef } from "@/components/Map/providers/controls";
import type { Position } from "@/types";

/** Close enough to read the streets around one place. */
const PLACE_ZOOM = 15;
/** Places closer together than this (degrees, some 50 m) are one place. */
const SAME_PLACE = 0.0005;

/** Moves the map to the given `[lat, lng]` places: to the one, or to fit them all. */
export function showOnMap(...places: Position[]): void {
  if (places.length === 0) return;
  const lats = places.map(([lat]) => lat);
  const lngs = places.map(([, lng]) => lng);
  const [south, north] = [Math.min(...lats), Math.max(...lats)];
  const [west, east] = [Math.min(...lngs), Math.max(...lngs)];
  if (north - south < SAME_PLACE && east - west < SAME_PLACE) {
    const zoom = Math.max(controlsRef.getZoom(), PLACE_ZOOM);
    controlsRef.focusOn((west + east) / 2, (south + north) / 2, zoom, { duration: 500 });
    return;
  }
  controlsRef.setBounds([
    [west, south],
    [east, north],
  ]);
}
