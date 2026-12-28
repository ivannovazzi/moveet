import { describe, expect, it } from "vitest";
import { GroundFrame } from "./groundFrame";

const mercator = (lat: number) => Math.asinh(Math.tan((lat * Math.PI) / 180));

describe("GroundFrame", () => {
  const frame = new GroundFrame(
    [
      [36.6, -1.45],
      [37.1, -1.15],
    ],
    600
  );

  it("reaches past the bounds by the margin", () => {
    expect(frame.u(36.6) * frame.width).toBeCloseTo(600, 0);
    expect((1 - frame.v(-1.15)) * frame.height).toBeCloseTo(600, 0);
  });

  it("lies on the map like the map itself, far from the equator too", () => {
    const north = new GroundFrame(
      [
        [10, 59.8],
        [10.6, 60.2],
      ],
      0
    );
    for (const lat of [59.85, 60, 60.15]) {
      const share = (mercator(lat) - mercator(59.8)) / (mercator(60.2) - mercator(59.8));
      expect(Math.abs(north.v(lat) - share) * north.height).toBeLessThan(0.05);
      expect(north.lat(north.v(lat))).toBeCloseTo(lat, 6);
    }
    expect(north.lng(north.u(10.3))).toBeCloseTo(10.3, 9);
  });
});
