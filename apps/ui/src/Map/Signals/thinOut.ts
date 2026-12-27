const METERS_PER_DEGREE = 111_320;

/**
 * The spots (at `[lng, lat]`) to keep so that no two are closer than `meters`. The
 * first of a group stays, so the same ones stay however the map is moved.
 *
 * Worked out here and not by deck.gl's collision filter, which only compares
 * pairs: in a street grid with a signal on every corner each one gives way to its
 * neighbour, and hardly any is left.
 */
export function thinOut<Spot extends { position: [number, number] }>(
  spots: readonly Spot[],
  meters: number
): Spot[] {
  const kept: Spot[] = [];
  if (spots.length === 0) return kept;
  const perLng = METERS_PER_DEGREE * Math.cos((spots[0].position[1] * Math.PI) / 180);
  // Cells as wide as the distance: only the eight around one can hold a spot too near.
  const cells = new Map<string, [number, number][]>();
  for (const spot of spots) {
    const x = (spot.position[0] * perLng) / meters;
    const y = (spot.position[1] * METERS_PER_DEGREE) / meters;
    const column = Math.floor(x);
    const row = Math.floor(y);
    let free = true;
    for (let i = column - 1; free && i <= column + 1; i++) {
      for (let j = row - 1; free && j <= row + 1; j++) {
        free = !cells.get(`${i}|${j}`)?.some(([a, b]) => Math.hypot(a - x, b - y) < 1);
      }
    }
    if (!free) continue;
    kept.push(spot);
    const key = `${column}|${row}`;
    cells.set(key, [...(cells.get(key) ?? []), [x, y]]);
  }
  return kept;
}
