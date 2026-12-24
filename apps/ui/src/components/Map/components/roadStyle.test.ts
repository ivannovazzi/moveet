import {
  hasLaneMarkings,
  isMajorRoad,
  isOneWay,
  roadLanes,
  roadLevel,
  roadMinPixels,
  roadRank,
  roadWidthMeters,
} from "./roadStyle";

const CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "service"];

describe("roadWidthMeters", () => {
  it("draws a more important road wider, near and far", () => {
    const twoWay = CLASSES.map((highway) => ({ highway, oneway: "no" }));
    for (const measure of [roadWidthMeters, roadMinPixels, roadRank]) {
      const values = twoWay.map(measure);
      expect(values).toEqual([...values].sort((a, b) => b - a));
      expect(new Set(values).size).toBe(values.length);
    }
  });

  it("follows the lanes, and a width on record before those", () => {
    const wide = roadWidthMeters({ highway: "primary", lanes: "4" });
    expect(wide).toBeGreaterThan(1.7 * roadWidthMeters({ highway: "primary", lanes: "2" }));
    expect(roadWidthMeters({ highway: "primary", lanes: "4", width: "9.5" })).toBe(9.5);
  });

  it("draws one side of a divided road narrower than both ways together", () => {
    expect(roadWidthMeters({ highway: "tertiary", oneway: "yes" })).toBeLessThan(
      roadWidthMeters({ highway: "tertiary" })
    );
  });

  it("gives an unknown or missing class, or a broken tag, a usable width", () => {
    for (const properties of [
      { highway: "track" },
      {},
      { width: "wide" },
      { width: "900" },
      { lanes: "lots" },
    ]) {
      const width = roadWidthMeters(properties);
      expect(width).toBeGreaterThan(2);
      expect(width).toBeLessThanOrEqual(40);
    }
  });
});

describe("what the tags say", () => {
  it("knows one-way roads by tag, and by class where the tag is left out", () => {
    expect(isOneWay({ highway: "primary", oneway: "yes" })).toBe(true);
    expect(isOneWay({ highway: "primary" })).toBe(false);
    expect(isOneWay({ highway: "motorway", oneway: "no" })).toBe(false);
    expect(isOneWay({ highway: "primary", oneway: "-1" })).toBe(true);
    expect(isOneWay({ highway: "tertiary", junction: "roundabout" })).toBe(true);
  });

  it("counts the lanes", () => {
    expect(roadLanes({ highway: "residential" })).toBe(2);
    expect(roadLanes({ highway: "trunk", oneway: "yes", lanes: "3" })).toBe(3);
    expect(roadLanes({ highway: "trunk", oneway: "yes" })).toBe(2);
    expect(roadLanes({ highway: "trunk_link", oneway: "yes" })).toBe(1);
  });

  it("paints lanes on the larger roads and where they were counted, never on earth", () => {
    expect(hasLaneMarkings({ highway: "secondary" })).toBe(true);
    expect(hasLaneMarkings({ highway: "residential" })).toBe(false);
    expect(hasLaneMarkings({ highway: "residential", lanes: "2" })).toBe(true);
    expect(hasLaneMarkings({ highway: "secondary", surface: "unpaved" })).toBe(false);
  });

  it("tells bridges and tunnels from streets", () => {
    expect(roadLevel({})).toBe("ground");
    expect(roadLevel({ bridge: "yes" })).toBe("bridge");
    expect(roadLevel({ bridge: "viaduct" })).toBe("bridge");
    expect(roadLevel({ bridge: "no" })).toBe("ground");
    expect(roadLevel({ tunnel: "yes" })).toBe("tunnel");
    expect(roadLevel({ tunnel: "building_passage" })).toBe("ground");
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
