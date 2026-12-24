import { describe, it, expect } from "vitest";
import { DEFAULT_START_OPTIONS, VEHICLE_RENDER, HEAT_LAYER, shouldSnapPosition } from "./constants";

describe("constants", () => {
  describe("DEFAULT_START_OPTIONS", () => {
    it("should have all required properties", () => {
      expect(DEFAULT_START_OPTIONS).toHaveProperty("minSpeed");
      expect(DEFAULT_START_OPTIONS).toHaveProperty("maxSpeed");
      expect(DEFAULT_START_OPTIONS).toHaveProperty("acceleration");
      expect(DEFAULT_START_OPTIONS).toHaveProperty("deceleration");
      expect(DEFAULT_START_OPTIONS).toHaveProperty("turnThreshold");
      expect(DEFAULT_START_OPTIONS).toHaveProperty("updateInterval");
      expect(DEFAULT_START_OPTIONS).toHaveProperty("speedVariation");
      expect(DEFAULT_START_OPTIONS).toHaveProperty("heatZoneSpeedFactor");
    });

    it("should have valid number values", () => {
      expect(DEFAULT_START_OPTIONS.minSpeed).toBeGreaterThan(0);
      expect(DEFAULT_START_OPTIONS.maxSpeed).toBeGreaterThan(DEFAULT_START_OPTIONS.minSpeed);
      expect(DEFAULT_START_OPTIONS.acceleration).toBeGreaterThan(0);
      expect(DEFAULT_START_OPTIONS.deceleration).toBeGreaterThan(0);
      expect(DEFAULT_START_OPTIONS.updateInterval).toBeGreaterThan(0);
    });

    it("should have reasonable default values", () => {
      expect(DEFAULT_START_OPTIONS.speedVariation).toBeGreaterThanOrEqual(0);
      expect(DEFAULT_START_OPTIONS.speedVariation).toBeLessThanOrEqual(1);
      expect(DEFAULT_START_OPTIONS.heatZoneSpeedFactor).toBeGreaterThan(0);
      expect(DEFAULT_START_OPTIONS.heatZoneSpeedFactor).toBeLessThanOrEqual(1);
    });
  });

  describe("VEHICLE_RENDER", () => {
    it("should define selection ring radius as a positive number", () => {
      expect(VEHICLE_RENDER.SELECTION_RING_RADIUS).toBe(6);
      expect(VEHICLE_RENDER.SELECTION_RING_RADIUS).toBeGreaterThan(0);
    });

    it("should define hit test radius larger than selection ring (for comfortable clicking)", () => {
      expect(VEHICLE_RENDER.HIT_TEST_RADIUS).toBe(8);
      expect(VEHICLE_RENDER.HIT_TEST_RADIUS).toBeGreaterThan(VEHICLE_RENDER.SELECTION_RING_RADIUS);
    });

    it("should define stroke widths as positive values less than 1", () => {
      expect(VEHICLE_RENDER.STROKE_WIDTH).toBe(0.5);
      expect(VEHICLE_RENDER.GLOW_STROKE_WIDTH).toBe(0.8);
      expect(VEHICLE_RENDER.SELECTION_RING_STROKE_WIDTH).toBe(0.4);
      expect(VEHICLE_RENDER.STROKE_WIDTH).toBeGreaterThan(0);
      expect(VEHICLE_RENDER.GLOW_STROKE_WIDTH).toBeGreaterThan(0);
      expect(VEHICLE_RENDER.SELECTION_RING_STROKE_WIDTH).toBeGreaterThan(0);
    });

    it("should define glow radii as positive integers", () => {
      expect(VEHICLE_RENDER.HOVER_GLOW_RADIUS).toBe(3);
      expect(VEHICLE_RENDER.SELECTED_GLOW_RADIUS).toBe(4);
      expect(VEHICLE_RENDER.SELECTED_GLOW_RADIUS).toBeGreaterThan(VEHICLE_RENDER.HOVER_GLOW_RADIUS);
    });
  });

  describe("shouldSnapPosition", () => {
    const speedMps = 40 * (1000 / 3600); // ~11 m/s, a typical moving vehicle

    it("animates a normal continuous step", () => {
      // ~5.5 m in 500 ms at 11 m/s is well within the plausible envelope.
      expect(
        shouldSnapPosition({
          elapsedMs: 500,
          distanceM: 5.5,
          speedMps,
        })
      ).toBe(false);
    });

    it("snaps a teleport/reposition (large jump in a short time)", () => {
      expect(
        shouldSnapPosition({
          elapsedMs: 500,
          distanceM: 2000,
          speedMps,
        })
      ).toBe(true);
    });

    it("does not snap a small reposition of a stopped vehicle (within the floor)", () => {
      expect(
        shouldSnapPosition({
          elapsedMs: 500,
          distanceM: 40,
          speedMps: 0,
        })
      ).toBe(false);
    });
  });

  describe("HEAT_LAYER", () => {
    it("should define viewport dimensions as positive integers", () => {
      expect(HEAT_LAYER.VIEWPORT_WIDTH).toBe(1300);
      expect(HEAT_LAYER.VIEWPORT_HEIGHT).toBe(1000);
      expect(Number.isInteger(HEAT_LAYER.VIEWPORT_WIDTH)).toBe(true);
      expect(Number.isInteger(HEAT_LAYER.VIEWPORT_HEIGHT)).toBe(true);
    });

    it("should have a landscape viewport (width > height)", () => {
      expect(HEAT_LAYER.VIEWPORT_WIDTH).toBeGreaterThan(HEAT_LAYER.VIEWPORT_HEIGHT);
    });
  });
});
