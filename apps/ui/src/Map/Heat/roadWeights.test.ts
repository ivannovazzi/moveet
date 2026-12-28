import { describe, expect, it } from "vitest";
import { GroundFrame } from "./groundFrame";
import { HeatField } from "./heatField";
import { RoadWeights } from "./roadWeights";

const SIDE = 0.02;
const frame = new GroundFrame(
  [
    [0, 0],
    [SIDE, SIDE],
  ],
  0
);

/** A road from west to east across the whole frame, `v` of the way up. */
const road = (highway: string | undefined, v: number) => ({
  geometry: {
    coordinates: [
      [0, SIDE * v],
      [SIDE, SIDE * v],
    ],
  },
  properties: { highway },
});

describe("RoadWeights", () => {
  it("counts a main road for more than a collector, and that for more than a side street", () => {
    const weights = new RoadWeights(frame, [
      road("primary", 0.2),
      road("tertiary", 0.5),
      road("residential", 0.8),
    ]);
    const [main, collector, small] = [0.2, 0.5, 0.8].map((v) => weights.at(0.5, v));
    expect(main).toBe(1);
    expect(collector).toBeLessThan(main);
    expect(small).toBeLessThan(collector);
    expect(small).toBeGreaterThan(0);
  });

  it("gives a place on two roads the weight of the larger, in any order", () => {
    const roads = [road("tertiary", 0.5), road("trunk_link", 0.5), road("service", 0.5)];
    expect(new RoadWeights(frame, roads).at(0.5, 0.5)).toBe(1);
    expect(new RoadWeights(frame, [...roads].reverse()).at(0.5, 0.5)).toBe(1);
  });

  it("covers the lanes beside the middle of the road, not the next street", () => {
    const weights = new RoadWeights(frame, [road("primary", 0.5), road("residential", 0.55)]);
    const metre = 1 / frame.height;
    expect(weights.at(0.5, 0.5 + 8 * metre)).toBe(1);
    expect(weights.at(0.5, 0.5 + 60 * metre)).toBeLessThan(1);
  });

  it("counts everything in full on a map with only small roads, or without classes", () => {
    for (const highway of ["residential", undefined]) {
      const weights = new RoadWeights(frame, [road(highway, 0.5)]);
      expect(weights.at(0.5, 0.5)).toBe(1);
      expect(weights.at(0.1, 0.1)).toBe(1);
    }
  });

  it("makes a jam on a main road hotter than more vehicles on side streets close together", () => {
    const streets = Array.from({ length: 9 }, (_, i) => 0.7 + i * 0.02);
    const weights = new RoadWeights(frame, [
      road("primary", 0.3),
      ...streets.map((v) => road("residential", v)),
    ]);
    // Twice the vehicles per metre on the main road, but 4.5 times as many in the side streets.
    const rows = [0.3, 0.3, ...streets];
    const spots = rows.flatMap((v) => Array.from({ length: 50 }, (_, i) => [(i + 0.5) / 50, v]));
    const at = new Float64Array(2);
    const store = {
      infoAt: () => ({}) as never,
      standing: new Uint8Array(spots.length),
      motion: {
        at,
        locate(slot: number) {
          at[0] = frame.lat(spots[slot][1]);
          at[1] = frame.lng(spots[slot][0]);
          return true;
        },
      } as never,
    };
    const everyone = {
      hidden: new Uint8Array(spots.length),
      mark: new Uint8Array(spots.length),
    };
    const hottest = (field: HeatField) => {
      field.begin(60_000, spots.length);
      field.collect(store, everyone, spots.length);
      field.finish();
      field.top(150);
      const row = (v: number) => {
        const from = Math.floor(v * field.rows) * field.columns;
        return Math.max(...field.blurred.subarray(from, from + field.columns));
      };
      return row(0.3) / Math.max(...streets.map(row));
    };
    expect(hottest(new HeatField(frame))).toBeLessThan(1);
    expect(hottest(new HeatField(frame, weights))).toBeGreaterThan(1);
  });

  it("answers at the very edge of the frame, and for a road that leaves it", () => {
    const weights = new RoadWeights(frame, [
      {
        ...road("primary", 0),
        geometry: {
          coordinates: [
            [-SIDE, 0],
            [2 * SIDE, 0],
          ],
        },
      },
    ]);
    expect(weights.at(0, 0)).toBe(1);
    expect(weights.at(0.9999, 0.9999)).toBeLessThan(1);
  });
});
