import { describe, expect, it } from "vitest";
import { WebMercatorViewport } from "@deck.gl/core";
import { carPxForZoom, metersPerPixelAt, vehicleScale } from "./vehicleAppearance";

describe("vehicleScale", () => {
  const scaleAt = (length: number, zoom: number) =>
    vehicleScale(length, zoom, metersPerPixelAt(zoom, 0));
  const pxAt = (length: number, zoom: number) =>
    (length * scaleAt(length, zoom)) / metersPerPixelAt(zoom, 0);

  it("is the true size where that can be seen, and never less", () => {
    expect(scaleAt(4.5, 20)).toBe(1);
    for (let zoom = 13; zoom <= 20; zoom++) expect(scaleAt(4.5, zoom)).toBeGreaterThanOrEqual(1);
  });

  it("keeps a car visible further out, growing gently with the map", () => {
    expect(pxAt(4.5, 13)).toBeGreaterThanOrEqual(8);
    for (let zoom = 13; zoom < 19; zoom++) {
      expect(pxAt(4.5, zoom + 1)).toBeGreaterThanOrEqual(pxAt(4.5, zoom));
    }
    expect(carPxForZoom(15, metersPerPixelAt(15, 0))).toBeCloseTo(pxAt(4.5, 15), 5);
  });

  it("keeps a bus longer than a car without covering the block", () => {
    const longer = pxAt(12, 14) / pxAt(4.5, 14);
    expect(longer).toBeGreaterThan(1.3);
    expect(longer).toBeLessThan(12 / 4.5);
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
