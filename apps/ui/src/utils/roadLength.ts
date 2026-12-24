import type { Position, Road } from "@/types";

const KM_PER_DEGREE = 111.195;

/** Ground distance between two [lng, lat] points a street apart, in km. */
function segmentKm([lng1, lat1]: Position, [lng2, lat2]: Position): number {
  const midLat = (((lat1 + lat2) / 2) * Math.PI) / 180;
  return Math.hypot((lng2 - lng1) * Math.cos(midLat), lat2 - lat1) * KM_PER_DEGREE;
}

/** Length of all of a road's streets together, in km. */
export function roadLengthKm(road: Road): number {
  let km = 0;
  for (const street of road.streets) {
    for (let i = 1; i < street.length; i++) km += segmentKm(street[i - 1], street[i]);
  }
  return km;
}
