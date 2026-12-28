import { describe, expect, it } from "vitest";
import { sampleRamp } from "./colorRamp";
import { HEAT_STOPS } from "./heatRamp";

describe("the heat ramp", () => {
  const ramp = sampleRamp(HEAT_STOPS, 256);

  it("starts out invisible and only gets more solid", () => {
    expect(ramp).toHaveLength(256);
    expect(ramp[0][3]).toBe(0);
    for (let i = 1; i < ramp.length; i++) expect(ramp[i][3]).toBeGreaterThanOrEqual(ramp[i - 1][3]);
  });

  it("has no step in it", () => {
    for (let i = 1; i < ramp.length; i++) {
      for (let k = 0; k < 4; k++) expect(Math.abs(ramp[i][k] - ramp[i - 1][k])).toBeLessThan(8);
    }
  });
});
