import { describe, expect, it } from "vitest";
import { stepPreset } from "./tempoScale";

describe("stepPreset", () => {
  it("goes one preset at a time and stops at the ends", () => {
    expect(stepPreset(1, 1)).toBe(60);
    expect(stepPreset(360, 1)).toBe(3600);
    expect(stepPreset(3600, 1)).toBe(3600);
    expect(stepPreset(360, -1)).toBe(60);
    expect(stepPreset(1, -1)).toBe(1);
  });

  it("finds the nearest preset from a value set on the slider", () => {
    expect(stepPreset(100, 1)).toBe(360);
    expect(stepPreset(100, -1)).toBe(60);
  });
});
