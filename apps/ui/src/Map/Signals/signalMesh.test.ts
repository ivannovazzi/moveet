import { describe, expect, it } from "vitest";
import { metersPerPixelAt, vehicleScale } from "../Vehicle/vehicleAppearance";
import { MESH_REFERENCE_LENGTH_M } from "../Vehicle/vehicleMeshes";
import {
  createSignalMesh,
  HALO_M,
  HOUSING_HALF_WIDTH_M,
  lampOf,
  PART,
  SIGNAL_HEIGHT_M,
  SIGNALS_FADE,
  signalLean,
  signalOpacity,
  signalScale,
} from "./signalMesh";

const COLORS = ["red", "amber", "green"] as const;

describe("the signal model", () => {
  const mesh = createSignalMesh();
  /** Where the corners of one part are: across, forward and up. */
  const corners = (part: number) => {
    const { positions, texCoords } = mesh;
    return Array.from({ length: texCoords.value.length / 2 }, (_, i) => i)
      .filter((i) => texCoords.value[i * 2 + 1] === part)
      .map((i) => Array.from(positions.value.slice(i * 3, i * 3 + 3)));
  };
  const up = (part: number) => {
    const heights = corners(part).map((corner) => corner[2]);
    return (Math.min(...heights) + Math.max(...heights)) / 2;
  };

  it("has red over amber over green, looking back at those who drive up to it", () => {
    const [red, amber, green] = COLORS.map((color) => up(PART.lamp + lampOf(color)));
    expect(red).toBeGreaterThan(amber);
    expect(amber).toBeGreaterThan(green);
    for (const color of COLORS) {
      expect(corners(PART.lamp + lampOf(color)).every(([, forward]) => forward < 0)).toBe(true);
    }
  });

  it("shows the light of each lamp behind and on both sides too, at its height", () => {
    for (const color of COLORS) {
      const glow = corners(PART.glow + lampOf(color));
      expect(glow.some(([, forward]) => forward > HOUSING_HALF_WIDTH_M / 2)).toBe(true);
      expect(glow.some(([across]) => across > HOUSING_HALF_WIDTH_M)).toBe(true);
      expect(glow.some(([across]) => across < -HOUSING_HALF_WIDTH_M)).toBe(true);
      expect(up(PART.glow + lampOf(color))).toBeCloseTo(up(PART.lamp + lampOf(color)), 1);
      expect(up(PART.halo + lampOf(color))).toBeCloseTo(up(PART.lamp + lampOf(color)), 1);
    }
    expect(HALO_M).toBeLessThanOrEqual(HOUSING_HALF_WIDTH_M * 1.5);
  });

  it("stands on the ground, as tall as it says, with normals of length one", () => {
    const heights = Array.from(mesh.positions.value).filter((_, i) => i % 3 === 2);
    expect(Math.min(...heights)).toBeCloseTo(0, 5);
    // The rim of a visor may be a little higher.
    expect(Math.max(...heights)).toBeCloseTo(SIGNAL_HEIGHT_M, 1);
    const { value: normals } = mesh.normals;
    for (let i = 0; i < normals.length; i += 3) {
      const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
      // The middle of a halo has none.
      if (length > 0) expect(length).toBeCloseTo(1, 4);
    }
  });
});

describe("how the camera sees it", () => {
  const zooms = Array.from({ length: 121 }, (_, i) => 14 + i * 0.05);

  it("is always a little taller than a car is long, and never jumps", () => {
    let last = 0;
    for (const zoom of zooms) {
      const metersPerPixel = metersPerPixelAt(zoom, 45);
      const height = (signalScale(zoom, 45) * SIGNAL_HEIGHT_M) / metersPerPixel;
      const car =
        (vehicleScale(MESH_REFERENCE_LENGTH_M, zoom, metersPerPixel) * MESH_REFERENCE_LENGTH_M) /
        metersPerPixel;
      expect(height / car).toBeGreaterThanOrEqual(1);
      expect(height / car).toBeLessThanOrEqual(1.2);
      if (last > 0) expect(height / last).toBeLessThan(1.05);
      expect(height).toBeGreaterThan(last * 0.9999);
      last = height;
    }
  });

  it("comes in gradually, before vehicles are models", () => {
    expect(signalOpacity(SIGNALS_FADE.from)).toBe(0);
    expect(signalOpacity(SIGNALS_FADE.to)).toBe(1);
    for (const zoom of zooms) {
      expect(signalOpacity(zoom + 0.05) - signalOpacity(zoom)).toBeLessThan(0.2);
    }
  });

  it("lays the signals back when seen from above, and has them upright in 3D", () => {
    expect(signalLean(0)).toBeGreaterThan(1);
    expect(signalLean(0)).toBeLessThan(Math.PI / 2);
    expect(signalLean(20)).toBeLessThan(signalLean(10));
    expect(signalLean(45)).toBe(0);
  });
});
