import { describe, expect, it } from "vitest";
import { WebMercatorViewport } from "@deck.gl/core";
import { iconSizeForZoom, metersPerPixelAt } from "./vehicleAppearance";

describe("iconSizeForZoom", () => {
  it("keeps a vehicle big enough to spot when a whole city is on screen", () => {
    // The body fills three quarters of the sprite's length and a third of its width.
    expect(iconSizeForZoom(9)).toBeGreaterThanOrEqual(14);
    expect(iconSizeForZoom(13)).toBeGreaterThanOrEqual(14);
  });

  it("grows with the map from there on, up to a limit", () => {
    expect(iconSizeForZoom(17)).toBeGreaterThan(iconSizeForZoom(16));
    expect(iconSizeForZoom(30)).toBe(iconSizeForZoom(25));
  });
});

describe("metersPerPixelAt", () => {
  it("agrees with the viewport deck.gl draws with", () => {
    for (const [zoom, latitude] of [
      [12, 0],
      [16, -1.29],
      [18, 52],
    ]) {
      const viewport = new WebMercatorViewport({
        width: 800,
        height: 600,
        longitude: 0,
        latitude,
        zoom,
      });
      expect(metersPerPixelAt(zoom, latitude) / viewport.metersPerPixel).toBeCloseTo(1, 2);
    }
  });
});
