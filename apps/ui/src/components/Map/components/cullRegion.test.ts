import { describe, expect, it } from "vitest";
import { nextCullRegion, type CullRegion } from "./cullRegion";
import type { ViewportBox } from "./roadCulling";

const view = (west: number, south: number, size = 1): ViewportBox => [
  [west, south],
  [west + size, south + size],
];
const next = (prev: CullRegion | null, box: ViewportBox | null, zoom = 15) =>
  nextCullRegion(prev, box, zoom, 13, 17);

describe("nextCullRegion", () => {
  const first = next(null, view(0, 0)) as CullRegion;

  it("covers more than the view", () => {
    const [[west, south], [east, north]] = first.box;
    expect(west).toBeLessThan(0);
    expect(south).toBeLessThan(0);
    expect(east).toBeGreaterThan(1);
    expect(north).toBeGreaterThan(1);
  });

  it("stays the same object while the view moves inside it, so nothing is uploaded", () => {
    expect(next(first, view(0.3, -0.3))).toBe(first);
    expect(next(first, view(0.2, 0.2, 0.5), 16)).toBe(first);
  });

  it("follows a view that leaves it", () => {
    const moved = next(first, view(0.6, 0)) as CullRegion;
    expect(moved).not.toBe(first);
    expect(moved.box[1][0]).toBeGreaterThan(1.6);
  });

  it("shrinks once the view is much smaller", () => {
    expect(next(first, view(0.4, 0.4, 0.2), 16.9)).not.toBe(first);
  });

  it("changes when the detail does", () => {
    expect(first).toMatchObject({ minor: true, detail: false });
    expect(next(first, view(0, 0), 12.9)).toMatchObject({ minor: false });
    expect(next({ ...first, zoom: 16.9 }, view(0, 0), 17)).toMatchObject({ detail: true });
  });

  it("keeps what it has while there is no view", () => {
    expect(next(first, null)).toBe(first);
    expect(next(null, null)).toBeNull();
  });
});
