import { describe, expect, it } from "vitest";
import { thinOut } from "./thinOut";

const METERS = 1 / 111_320;

/** A street grid with a signal every 80 m, at the equator. */
const GRID = Array.from({ length: 900 }, (_, i): [number, number] => [
  (i % 30) * 80 * METERS,
  Math.floor(i / 30) * 80 * METERS,
]);

describe("thinOut", () => {
  it("keeps the ones that are far enough apart, and one of each group", () => {
    const spots: [number, number][] = [
      [0, 0],
      [20 * METERS, 0],
      [200 * METERS, 0],
    ];
    expect(thinOut(spots, 100)).toEqual([spots[0], spots[2]]);
    expect(thinOut(spots, 10)).toEqual(spots);
    expect(thinOut([], 10)).toEqual([]);
  });

  it("covers all of a dense street grid without crowding it", () => {
    const kept = thinOut(GRID, 200);
    const apart = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) / METERS;
    for (const [i, a] of kept.entries()) {
      for (const b of kept.slice(i + 1)) expect(apart(a, b)).toBeGreaterThanOrEqual(199.9);
    }
    for (const spot of GRID) {
      expect(Math.min(...kept.map((a) => apart(a, spot)))).toBeLessThan(200);
    }
  });
});
