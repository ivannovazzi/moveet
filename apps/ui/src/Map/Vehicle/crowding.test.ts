import { describe, expect, it } from "vitest";
import { measureCrowding, type CrowdingSource } from "./crowding";
import { carPxForZoom, metersPerPixelAt } from "./vehicleAppearance";

const ZOOM = 14;
/** Degrees of longitude a car and the room around it cover at ZOOM on the equator. */
const SPOT = (1.3 * carPxForZoom(ZOOM, metersPerPixelAt(ZOOM, 0)) * 360) / (512 * 2 ** ZOOM);
const EVERYWHERE = { west: 0, south: 0, east: 0, north: 0 };

function source(points: [lng: number, lat: number][]): CrowdingSource {
  return {
    slots: points.length,
    lng: Float64Array.from(points, (p) => p[0]),
    lat: Float64Array.from(points, (p) => p[1]),
    infoAt: () => ({}),
  };
}
const none = new Uint8Array(1000);

describe("measureCrowding", () => {
  it("is one vehicle per spot while no sprite covers another", () => {
    const spread = source(Array.from({ length: 50 }, (_, i) => [1 + i * 2 * SPOT, 1]));
    expect(measureCrowding(spread, none, EVERYWHERE, ZOOM)).toEqual({ vehicles: 50, perSpot: 1 });
  });

  it("grows as sprites pile up, and as the same fleet is seen from further out", () => {
    const row = source(Array.from({ length: 100 }, (_, i) => [1 + i * 0.5 * SPOT, 1]));
    const near = measureCrowding(row, none, EVERYWHERE, ZOOM).perSpot;
    const far = measureCrowding(row, none, EVERYWHERE, ZOOM - 2).perSpot;
    expect(near).toBeCloseTo(2, 0);
    expect(far).toBeGreaterThan(near * 2);
  });

  it("counts only what is drawn: not hidden, not unplaced, not off screen", () => {
    const fleet = source([
      [1, 1],
      [1.2, 1],
      [0, 0],
      [9, 9],
    ]);
    const hidden = Uint8Array.from([0, 1, 0, 0]);
    const box = { west: 0.5, south: 0.5, east: 2, north: 2 };
    expect(measureCrowding(fleet, hidden, box, ZOOM)).toEqual({ vehicles: 1, perSpot: 1 });
  });

  it("is nothing for an empty view", () => {
    expect(measureCrowding(source([]), none, EVERYWHERE, ZOOM)).toEqual({
      vehicles: 0,
      perSpot: 0,
    });
  });
});
