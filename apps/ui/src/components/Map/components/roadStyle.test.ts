import { describe, expect, it } from "vitest";
import { flatten, isMajorRoad, roadWidthMeters } from "./roadStyle";

describe("roadWidthMeters", () => {
  it("draws a more important road wider", () => {
    const widths = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential"].map(
      roadWidthMeters
    );
    expect(widths).toEqual([...widths].sort((a, b) => b - a));
    expect(new Set(widths).size).toBe(widths.length);
  });

  it("gives an unknown or missing class a usable width", () => {
    expect(roadWidthMeters("track")).toBeGreaterThan(0);
    expect(roadWidthMeters(undefined)).toBeGreaterThan(0);
  });
});

describe("isMajorRoad", () => {
  it("goes by the OSM class, which every network carries", () => {
    expect(isMajorRoad({ highway: "trunk" })).toBe(true);
    expect(isMajorRoad({ highway: "secondary_link" })).toBe(true);
    expect(isMajorRoad({ highway: "residential" })).toBe(false);
    expect(isMajorRoad({})).toBe(false);
  });

  it("still honours the older type flag", () => {
    expect(isMajorRoad({ type: "highway" })).toBe(true);
  });
});

describe("flatten", () => {
  it("is the colour over the ground, with nothing left to blend", () => {
    expect(flatten([100, 200, 0, 255], [0, 0, 0, 255], 0.5)).toEqual([50, 100, 0, 255]);
    expect(flatten([100, 200, 0, 255], [20, 20, 20, 255], 1)).toEqual([100, 200, 0, 255]);
  });
});
