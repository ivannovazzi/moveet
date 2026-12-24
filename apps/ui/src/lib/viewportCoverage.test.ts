import { describe, expect, it } from "vitest";
import { nextCoverage } from "./viewportCoverage";

const view = (minLng: number, size = 1) => ({
  minLat: 0,
  maxLat: size,
  minLng,
  maxLng: minLng + size,
});

describe("nextCoverage", () => {
  it("reaches past the view on every side", () => {
    expect(nextCoverage(null, view(10))).toEqual({
      minLat: -0.5,
      maxLat: 1.5,
      minLng: 9.5,
      maxLng: 11.5,
    });
  });

  it("stays the same object while the view is well inside it", () => {
    const area = nextCoverage(null, view(10));
    expect(nextCoverage(area, view(10.25))).toBe(area);
  });

  it("moves on before the view reaches its edge", () => {
    const area = nextCoverage(null, view(10));
    const next = nextCoverage(area, view(10.4));
    expect(next?.maxLng).toBeCloseTo(11.9);
  });

  it("narrows once the map is zoomed in far enough", () => {
    const area = nextCoverage(null, view(10));
    const near = { minLat: 0.45, maxLat: 0.55, minLng: 10.45, maxLng: 10.55 };
    expect(nextCoverage(area, near)?.maxLng).toBeCloseTo(10.6);
  });

  it("covers everything without a view", () => {
    expect(nextCoverage(nextCoverage(null, view(10)), null)).toBeNull();
  });
});
