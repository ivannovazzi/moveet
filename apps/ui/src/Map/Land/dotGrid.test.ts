import { describe, expect, it } from "vitest";
import { dotGridFrame, dotGridPoints, MIN_GAP_PX } from "./dotGrid";

const view = { longitude: 9.67, latitude: 45.695, zoom: 13.4, width: 1440, height: 900 };

describe("the dots on the map", () => {
  it.each([3, 9.2, 13.4, 17.99, 19])("are never closer than the least gap at zoom %d", (zoom) => {
    const { level } = dotGridFrame({ ...view, zoom });
    const gap = (512 * 2 ** zoom) / level;
    expect(gap).toBeGreaterThanOrEqual(MIN_GAP_PX);
    expect(gap).toBeLessThan(2 * MIN_GAP_PX);
  });

  it("bring up the ones in between as the camera goes in", () => {
    const from = Math.ceil(view.zoom + Math.log2(512 / MIN_GAP_PX)) - Math.log2(512 / MIN_GAP_PX);
    const at = (zoom: number) => dotGridFrame({ ...view, zoom });
    expect(at(from + 0.01).fine).toBeCloseTo(0.01);
    expect(at(from + 0.99).fine).toBeCloseTo(0.99);
  });

  it("stay the same ones while the map moves a little", () => {
    const { fine: _, ...before } = dotGridFrame(view);
    const { fine: __, ...after } = dotGridFrame({ ...view, longitude: view.longitude + 1e-6 });
    expect(after).toEqual(before);
  });

  it("cover the window, and no more than they must", () => {
    const { coarse, between } = dotGridPoints(dotGridFrame(view));
    const lngs = [...coarse, ...between].map(([lng]) => lng);
    const halfWidth = (view.width / 2 / (512 * 2 ** view.zoom)) * 360;
    expect(Math.min(...lngs)).toBeLessThan(view.longitude - halfWidth);
    expect(Math.max(...lngs)).toBeGreaterThan(view.longitude + halfWidth);
    expect(coarse.length + between.length).toBeLessThan(40_000);
    expect(between.length).toBe(3 * coarse.length);
  });
});
