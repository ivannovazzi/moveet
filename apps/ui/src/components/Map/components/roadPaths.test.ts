import { describe, expect, it } from "vitest";
import type { RoadNetwork } from "@/types";
import { coarsePath, Junctions, roadMeasures, roadsByLevel, type DrawnRoad } from "./roadPaths";
import type { RoadProperties } from "./roadStyle";

type RoadFeature = RoadNetwork["features"][number];
/** One metre along the equator, in degrees. */
const M = 1 / 111_320;

function feature(properties: RoadProperties, meters: [number, number][]): RoadFeature {
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates: meters.map(([x, y]) => [x * M, y * M]) },
    properties,
  } as RoadFeature;
}
function drawn(properties: RoadProperties, meters: [number, number][]): DrawnRoad {
  const { tunnel, ground, bridge } = roadsByLevel([feature(properties, meters)]);
  return [...tunnel, ...ground, ...bridge][0];
}

describe("roadsByLevel", () => {
  it("draws the more important road on top, and bridges over everything", () => {
    const line: [number, number][] = [
      [0, 0],
      [100, 0],
    ];
    const { tunnel, ground, bridge } = roadsByLevel([
      feature({ highway: "trunk" }, line),
      feature({ highway: "service" }, line),
      feature({ highway: "residential", bridge: "yes" }, line),
      feature({ highway: "primary", tunnel: "yes" }, line),
      feature({ highway: "tertiary" }, line),
    ]);
    const ranks = ground.map((road) => road.rank);
    expect(ranks).toHaveLength(3);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(tunnel).toHaveLength(1);
    expect(bridge).toHaveLength(1);
  });

  it("keeps the minor roads from far out, coarse, and the major ones as they are", () => {
    const bends: [number, number][] = Array.from({ length: 21 }, (_, i) => [i * 10, i % 2]);
    const { ground } = roadsByLevel(
      [
        feature({ highway: "residential" }, bends),
        feature({ highway: "primary" }, bends),
        feature({ highway: "residential" }, [
          [0, 0],
          [12, 0],
        ]),
      ],
      true
    );
    expect(ground).toHaveLength(2);
    expect(ground[0].path.length).toBeLessThan(8);
    expect(ground[1].path).toHaveLength(21);
  });
});

describe("coarsePath", () => {
  it("keeps both ends, so the road still meets its neighbours", () => {
    const path = Array.from({ length: 30 }, (_, i): [number, number] => [i * 7 * M, 0]);
    const coarse = coarsePath(path);
    expect(coarse[0]).toEqual(path[0]);
    expect(coarse.at(-1)).toEqual(path.at(-1));
    expect(coarse.length).toBeLessThan(8);
  });

  it("leaves out what is too short to see", () => {
    expect(
      coarsePath([
        [0, 0],
        [20 * M, 0],
      ])
    ).toEqual([]);
    expect(coarsePath([[0, 0]])).toEqual([]);
  });
});

describe("markings at junctions", () => {
  const main = drawn({ highway: "primary" }, [
    [0, 0],
    [100, 0],
    [200, 0],
  ]);
  const crossing = drawn({ highway: "primary" }, [
    [100, -50],
    [100, 0],
    [100, 50],
  ]);
  const side = drawn({ highway: "residential" }, [
    [100, 0],
    [100, 80],
  ]);

  it("stops the lanes of a road where one like it crosses", () => {
    const junctions = new Junctions([main, crossing]);
    expect(junctions.cuts(main.path[1], main.rank)).toBe(true);
    const measures = roadMeasures(main, junctions);
    // Per point: along the road, since the last junction, to the next one.
    expect(measures[0]).toBe(0);
    expect(measures[2]).toBeCloseTo(100, 0);
    expect(measures[4]).toBeCloseTo(100, 0);
    expect(measures[5]).toBe(0);
    expect(measures[9]).toBeCloseTo(100, 0);
  });

  it("runs them past a side street, whose own lanes end there", () => {
    const junctions = new Junctions([main, side]);
    expect(junctions.cuts(main.path[1], main.rank)).toBe(false);
    expect(junctions.cuts(side.path[0], side.rank)).toBe(true);
  });

  it("does not take two pieces of one road for a junction", () => {
    const next = drawn({ highway: "primary" }, [
      [200, 0],
      [300, 0],
    ]);
    expect(new Junctions([main, next]).cuts(main.path[2], main.rank)).toBe(false);
  });

  it("takes the round end off a wide road that ends on a narrow one", () => {
    const ring = drawn({ highway: "tertiary", junction: "roundabout" }, [
      [0, -20],
      [0, 0],
      [0, 20],
    ]);
    const junctions = new Junctions([main, ring]);
    const [, , , start] = roadMeasures(main, junctions);
    expect(start / 255).toBeGreaterThan(0.2);
    expect(start / 255).toBeLessThan(0.9);
    // Not where it goes on, nor where the other road is as wide, nor at a dead end.
    expect(junctions.capCut(ring.path[1], ring.width)).toBe(0);
    expect(new Junctions([main, crossing]).capCut(main.path[1], main.width)).toBe(0);
    expect(roadMeasures(main, junctions)[7]).toBe(0);
  });
});
