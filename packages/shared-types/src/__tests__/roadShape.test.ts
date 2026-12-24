import { describe, expect, it } from "vitest";
import { laneMiddleMeters, laneWidthMeters, roadLanes, roadWidthMeters } from "../roadShape";

describe("laneMiddleMeters", () => {
  it("counts from the kerb on a one-way road", () => {
    const road = { widthMeters: 11, lanes: 3, isOneWay: true };
    const lane = laneWidthMeters(11, 3);
    expect([0, 1, 2].map((i) => laneMiddleMeters(road, i))).toEqual([lane, 0, -lane]);
  });

  it("keeps each direction to its own side", () => {
    for (const lanes of [1, 2, 3, 4, 5, 8]) {
      const road = { widthMeters: 20, lanes, isOneWay: false };
      for (let lane = 0; lane < 8; lane++) {
        expect(laneMiddleMeters(road, lane)).toBeGreaterThanOrEqual(
          laneWidthMeters(20, Math.max(2, lanes)) / 2
        );
      }
    }
  });

  it("stays on the road, whatever its tags say", () => {
    for (const tags of [
      { highway: "service" },
      { highway: "residential", lanes: "1" },
      { highway: "primary", lanes: "5" },
      { highway: "motorway", oneway: "yes" },
      { highway: "tertiary", width: "5", lanes: "3" },
    ]) {
      const widthMeters = roadWidthMeters(tags);
      const lanes = roadLanes(tags);
      const aside = laneMiddleMeters({ widthMeters, lanes, isOneWay: "oneway" in tags }, 0);
      expect(Math.abs(aside)).toBeLessThan(widthMeters / 2);
    }
  });
});
