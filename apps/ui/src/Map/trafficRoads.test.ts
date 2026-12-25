import { describe, expect, it } from "vitest";
import type { TrafficRoad } from "@moveet/shared-types";
import { roadWidthMeters } from "@/components/Map/components/roadStyle";
import type { RoadNetwork } from "@/types";
import { colorScale, laneSpread, trafficFromZoom, trafficLine } from "./trafficRoads";

const way = (properties: Record<string, unknown>) =>
  ({
    type: "Feature",
    properties: { highway: "primary", ...properties },
    geometry: {
      type: "LineString",
      coordinates: [
        [36.8, -1.28],
        [36.81, -1.28],
        [36.82, -1.28],
      ],
    },
  }) as unknown as RoadNetwork["features"][number];

const line = (road: TrafficRoad, properties = {}, side: "left" | "right" = "right") =>
  trafficLine(road, [way(properties)], side);

describe("trafficLine", () => {
  it("runs along the points of the way in driving direction", () => {
    expect(line([0, 0, 1, 1])?.path).toEqual([
      [36.8, -1.28],
      [36.81, -1.28],
    ]);
    expect(line([0, 2, 0, 1])?.path.map(([x]) => x)).toEqual([36.82, 36.81, 36.8]);
  });

  it("lies in its own half of a two-way road, on the driving side", () => {
    const right = line([0, 0, 2, 2]);
    const left = line([0, 0, 2, 2], {}, "left");
    expect(right?.offset).toBeGreaterThan(0);
    expect(left?.offset).toBe(-(right?.offset ?? 0));
    // It fits: from the middle of the road to its edge is half the width.
    for (const level of [1, 2, 3, 4] as const) {
      const { widthMeters = 0, offset = 0 } = line([0, 0, 2, level]) ?? {};
      const road = (line([0, 0, 2, 1])?.widthMeters ?? 0) / 0.26;
      expect(widthMeters * offset - widthMeters / 2).toBeGreaterThan(0);
      expect(widthMeters * offset + widthMeters / 2).toBeLessThan(road / 2);
    }
  });

  it.each([{ oneway: "yes" }, { oneway: "-1" }, { junction: "roundabout" }])(
    "lies in the middle of a road with one direction: %o",
    (properties) => {
      expect(line([0, 0, 2, 1], properties)?.offset).toBeCloseTo(0);
    }
  );

  it("stays a line in the middle of its half on a road of many lanes", () => {
    const usual = line([0, 0, 2, 1]);
    const wide = line([0, 0, 2, 1], { lanes: "6" });
    expect(wide?.widthMeters).toBeCloseTo(usual?.widthMeters ?? 0);
    const aside = (wide?.offset ?? 0) * (wide?.widthMeters ?? 0);
    expect(aside).toBeCloseTo(roadWidthMeters({ highway: "primary", lanes: "6" }) / 4);
  });

  it("gets wider with every level, so that the colour is not all there is", () => {
    const widths = ([1, 2, 3, 4] as const).map((level) => line([0, 0, 2, level])?.widthMeters ?? 0);
    expect(widths).toEqual([...widths].sort((a, b) => a - b));
    expect(new Set(widths).size).toBe(4);
  });

  it("is nothing for a road this network does not have", () => {
    expect(line([1, 0, 2, 1])).toBeNull();
    expect(line([0, 0, 3, 1])).toBeNull();
  });
});

describe("what is shown at a zoom", () => {
  it("starts with the big roads and adds smaller ones", () => {
    const zooms = ["trunk", "secondary", "tertiary", "residential"].map(trafficFromZoom);
    expect(zooms).toEqual([...zooms].sort((a, b) => a - b));
    expect(trafficFromZoom("primary_link")).toBe(trafficFromZoom("primary"));
  });

  it("parts the directions only where a road has room for two", () => {
    expect(laneSpread(12)).toBe(0);
    expect(laneSpread(17)).toBe(1);
  });

  it("makes room for the lanes close up", () => {
    expect(colorScale(15)).toBe(1);
    // A level closer everything on the ground is twice the size, but not the colour.
    const onScreen = (zoom: number) => colorScale(zoom) * 2 ** zoom;
    expect(onScreen(19) / onScreen(18)).toBeCloseTo(1, 1);
    expect(onScreen(20) / onScreen(18)).toBeCloseTo(1, 1);
  });
});
