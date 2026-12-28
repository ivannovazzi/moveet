import { describe, expect, it } from "vitest";
import { WebMercatorViewport } from "@deck.gl/core";
import { GroundPlane, HexCount } from "./hexCount";

/** Always the same numbers from 0 to 1. */
function randomly(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function places(count: number, spread: number): [number, number][] {
  const next = randomly(7);
  return Array.from({ length: count }, () => [(next() - 0.5) * spread, (next() - 0.5) * spread]);
}

function countOf(points: [number, number][], radius: number, count = new HexCount()): HexCount {
  count.begin(radius, points.length);
  for (const [x, y] of points) count.add(x, y);
  return count;
}

describe("HexCount", () => {
  it("counts every vehicle in the hexagon whose middle is nearest", () => {
    const radius = 1;
    const points = places(3000, 24);
    const count = countOf(points, radius);

    // The slow way: the nearest of all middles there are.
    const expected = new Map<string, number>();
    const key = (x: number, y: number) => `${x.toFixed(3)} ${y.toFixed(3)}`;
    for (const [x, y] of points) {
      let best = "";
      let least = Number.POSITIVE_INFINITY;
      for (let row = -12; row <= 12; row++) {
        for (let column = -12; column <= 12; column++) {
          const middleX = (column + (row & 1) / 2) * Math.sqrt(3) * radius;
          const middleY = row * 1.5 * radius;
          const distance = Math.hypot(x - middleX, y - middleY);
          if (distance < least) {
            least = distance;
            best = key(middleX, middleY);
          }
        }
      }
      expected.set(best, (expected.get(best) ?? 0) + 1);
    }

    const counted = new Map<string, number>();
    for (let i = 0; i < count.cells; i++) {
      counted.set(key(count.x(i), count.y(i)), count.counts[i]);
    }
    expect(counted).toEqual(expected);
    const values = [...expected.values()];
    expect(count.range()).toEqual([Math.min(...values), Math.max(...values)]);
  });

  it("loses none of 50,000, most of them in one place", () => {
    const points = [
      ...places(20_000, 500),
      ...Array.from({ length: 30_000 }, (): [number, number] => [0.1, 0.1]),
    ];
    const count = countOf(points, 1);
    let sum = 0;
    for (let i = 0; i < count.cells; i++) sum += count.counts[i];
    expect(sum).toBe(50_000);
    expect(count.range()?.[1]).toBeGreaterThanOrEqual(30_000);
  });

  it("starts at nothing each time, whatever was counted before", () => {
    const count = countOf(places(500, 10), 1);
    countOf([[0, 0]], 2, count);
    expect(count.cells).toBe(1);
    expect(count.range()).toEqual([1, 1]);
    countOf([], 2, count);
    expect(count.range()).toBeNull();
  });

  it("finds the same hexagon in another count", () => {
    const now = countOf(
      [
        [0, 0],
        [10, 10],
      ],
      1
    );
    const before = countOf(
      [
        [0.1, 0],
        [0, 0.1],
      ],
      1
    );
    expect(before.countIn(now, 0)).toBe(2);
    expect(before.countIn(now, 1)).toBe(0);
    expect(new HexCount().countIn(now, 0)).toBe(0);
  });
});

describe("GroundPlane", () => {
  it("measures the ground as deck.gl does, near and far", () => {
    const plane = new GroundPlane(10, 45);
    const viewport = new WebMercatorViewport({ width: 1, height: 1, zoom: 0 });
    const [x0, y0] = viewport.projectFlat([10, 45]);
    for (const [lng, lat] of [
      [10.1, 45.1],
      [9.6, 44.51],
      [11, 46],
      [36.8, -1.3],
    ]) {
      const [x, y] = viewport.projectFlat([lng, lat]);
      // A millionth of a unit is about five centimetres.
      expect(plane.x(lng)).toBeCloseTo(x - x0, 6);
      expect(plane.y(lat)).toBeCloseTo(y - y0, 6);
    }
  });
});
