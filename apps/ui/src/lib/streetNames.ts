import type { Position, Road } from "@/types";

/** A street further away than this does not say where the point is. */
const MAX_DISTANCE_M = 250;
const METRES_PER_DEGREE = 111_320;

/** Names found so far, for as long as the map they belong to is loaded. */
const known = new WeakMap<readonly Road[], Map<string, string | null>>();

/** The name of the street closest to a `[lat, lng]` position, or null. */
export function streetNear(roads: readonly Road[], position: Position): string | null {
  let names = known.get(roads);
  if (!names) known.set(roads, (names = new Map()));
  const key = position.join();
  let name = names.get(key);
  if (name === undefined) names.set(key, (name = findStreet(roads, position)));
  return name;
}

/** What to call a place: its label, the street it is on, or its coordinates. */
export function placeName(roads: readonly Road[], position: Position, label?: string): string {
  return (
    label || streetNear(roads, position) || `${position[0].toFixed(4)}, ${position[1].toFixed(4)}`
  );
}

function findStreet(roads: readonly Road[], [lat, lng]: Position): string | null {
  const metresPerLng = METRES_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
  let name: string | null = null;
  let best = MAX_DISTANCE_M ** 2;
  for (const road of roads) {
    if (!road.name) continue;
    for (const street of road.streets) {
      for (let i = 0; i < street.length; i++) {
        // Relative to the point, in metres; streets are [lng, lat].
        const bx = (street[i][0] - lng) * metresPerLng;
        const by = (street[i][1] - lat) * METRES_PER_DEGREE;
        const from = street[Math.max(0, i - 1)];
        const ax = (from[0] - lng) * metresPerLng;
        const ay = (from[1] - lat) * METRES_PER_DEGREE;
        const dx = bx - ax;
        const dy = by - ay;
        const length = dx * dx + dy * dy;
        const t = length === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / length));
        const distance = (ax + t * dx) ** 2 + (ay + t * dy) ** 2;
        if (distance < best) {
          best = distance;
          name = road.name;
        }
      }
    }
  }
  return name;
}
