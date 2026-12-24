import { describe, expect, it } from "vitest";
import { lightAt, type MapLight } from "./light";

/** What `mapLight_shade` makes of a white surface with this normal. */
function shade(light: MapLight, normal: [number, number, number]): number[] {
  const { sunDirection: sun, sunColor, skyColor, groundColor } = light;
  const facing = Math.max(0, normal[0] * sun[0] + normal[1] * sun[1] + normal[2] * sun[2]);
  const up = normal[2] * 0.5 + 0.5;
  return sunColor.map((c, i) => groundColor[i] + (skyColor[i] - groundColor[i]) * up + c * facing);
}
const HOURS = Array.from({ length: 48 }, (_, i) => i / 2);

describe("lightAt", () => {
  it("never burns a white surface out, at any hour, whichever way it faces", () => {
    // The old light added up to well over 1, and every vehicle came out white.
    for (const hour of HOURS) {
      const light = lightAt(hour);
      for (const normal of [[0, 0, 1], [0, -1, 0], light.sunDirection] as const) {
        for (const channel of shade(light, [...normal])) expect(channel).toBeLessThanOrEqual(1.17);
      }
      for (const channel of shade(light, [0, 0, 1])) expect(channel).toBeLessThanOrEqual(1.1);
    }
  });

  it("lights each face of a box differently, so its edges show", () => {
    for (const hour of [8, 12, 17, 23]) {
      const light = lightAt(hour);
      const [top] = shade(light, [0, 0, 1]);
      const [front] = shade(light, [0, -1, 0]);
      const [back] = shade(light, [0, 1, 0]);
      expect(top - front).toBeGreaterThan(0.04);
      expect(front - back).toBeGreaterThan(0.04);
    }
  });

  it("moves the sun from east to west, always above and on the viewer's side", () => {
    expect(lightAt(7).sunDirection[0]).toBeGreaterThan(0.3);
    expect(lightAt(18).sunDirection[0]).toBeLessThan(-0.3);
    for (const hour of HOURS) {
      const [x, y, z] = lightAt(hour).sunDirection;
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
      expect(y).toBeLessThan(0);
      expect(z).toBeGreaterThan(0.3);
    }
  });

  it("is night after dusk and before dawn, with no jump at midnight", () => {
    expect(lightAt(12).night).toBe(0);
    expect(lightAt(22).night).toBe(1);
    expect(lightAt(3).night).toBe(1);
    expect(lightAt(18.75).night).toBeCloseTo(0.5, 1);
    expect(lightAt(23.99).night).toBe(lightAt(0).night);
  });
});
