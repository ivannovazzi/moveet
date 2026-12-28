import { describe, expect, it } from "vitest";
import { quantizeBreaks } from "../ScaleLegend";
import type { RGBAColor } from "./densityView";
import { HexCount } from "./hexCount";
import { HexInstances, stepOf } from "./hexInstances";

const COLORS: RGBAColor[] = [
  [10, 0, 0, 100],
  [20, 0, 0, 150],
  [30, 0, 0, 200],
];

/** One hexagon after the other along a row, with this many vehicles in each. */
function countOf(...vehicles: number[]): HexCount {
  const count = new HexCount();
  count.begin(1, 100);
  vehicles.forEach((most, column) => {
    for (let i = 0; i < most; i++) count.add(column * Math.sqrt(3), 0);
  });
  return count;
}

function colorsOf(instances: HexInstances) {
  return Array.from({ length: instances.count }, (_, i) => ({
    from: [...instances.bytes.subarray(i * 16 + 8, i * 16 + 12)],
    to: [...instances.bytes.subarray(i * 16 + 12, i * 16 + 16)],
  }));
}

describe("stepOf", () => {
  it("gives a count the colour that the legend shows for it", () => {
    const domain: [number, number] = [2, 74];
    const breaks = quantizeBreaks(domain, 6);
    for (let count = 2; count <= 74; count++) {
      const step = stepOf(count, domain, 6);
      expect(count).toBeGreaterThanOrEqual(breaks[step]);
      expect(count).toBeLessThanOrEqual(breaks[step + 1]);
    }
    expect(stepOf(2, domain, 6)).toBe(0);
    expect(stepOf(74, domain, 6)).toBe(5);
  });

  it("does not divide by nothing when all are the same", () => {
    expect(stepOf(3, [3, 3], 6)).toBe(0);
  });
});

describe("HexInstances", () => {
  it("goes from the last colour to the new one, and from and to nothing", () => {
    const instances = new HexInstances();
    // The first gets fuller, the second stays, the third is new, the fourth empties.
    const isChanged = instances.fill(countOf(9, 1, 5), countOf(1, 1, 0, 9), COLORS);
    expect(isChanged).toBe(true);
    const none = [0, 0, 0, 0];
    expect(colorsOf(instances)).toEqual([
      { from: COLORS[0], to: COLORS[2] },
      { from: COLORS[0], to: COLORS[0] },
      { from: none, to: COLORS[1] },
      { from: COLORS[2], to: none },
    ]);
  });

  it("says when there is nothing to change", () => {
    const instances = new HexInstances();
    expect(instances.fill(countOf(1, 9), countOf(1, 9), COLORS)).toBe(false);
    const count = countOf(1, 9);
    expect(instances.fill(count, count, COLORS)).toBe(false);
    expect(instances.count).toBe(2);
  });
});
