import fs from "fs";
import os from "os";
import path from "path";
import type { FeatureCollection, LineString } from "geojson";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeModel } from "./elevationFiles.fixture.js";
import { addHeightsToFile, setHeights } from "./heights.js";

const LAT = 45.7;
/** Degrees of longitude per metre there. */
const METER = 1 / (111_195 * Math.cos((LAT * Math.PI) / 180));

type Way = { at: number[]; tags?: Record<string, string>; lat?: number };

/** Ways running east, with points at the given metres. */
function network(...ways: Way[]): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: ways.map(({ at, tags = {}, lat = LAT }) => ({
      type: "Feature",
      properties: { highway: "residential", ...tags },
      geometry: {
        type: "LineString",
        coordinates: at.map((m) => [m * METER, lat]),
      },
    })),
  };
}

const heights = (fc: FeatureCollection, way = 0) =>
  (fc.features[way].geometry as LineString).coordinates.map((c) => c[2]);
const range = (from: number, to: number, step = 20) =>
  Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);
const steepest = (h: number[], step = 20) =>
  Math.max(...h.slice(1).map((v, i) => Math.abs(v - h[i]) / step));
/** Heights by metres east. */
const profile = (f: (m: number) => number) => (lon: number) => f(lon / METER);

describe("setHeights", () => {
  it("gives every road point a height to 0.1 m, and points of interest none", () => {
    const fc = network({ at: range(0, 200) });
    fc.features.push({
      type: "Feature",
      properties: { amenity: "cafe" },
      geometry: { type: "Point", coordinates: [0, LAT] },
    });
    expect(setHeights(fc, () => 249.96)).toBe(11);
    expect(new Set(heights(fc))).toEqual(new Set([250]));
    expect((fc.features[1].geometry as { coordinates: number[] }).coordinates).toHaveLength(2);
  });

  it("takes out a house beside the street but keeps a hill", () => {
    const house = profile((m) => (m >= 380 && m <= 420 ? 112 : 100));
    const flat = network({ at: range(0, 800) });
    setHeights(flat, house);
    // The house's walls would be a slope of 60 percent.
    expect(steepest(heights(flat))).toBeLessThan(0.12);
    expect(Math.max(...heights(flat))).toBeLessThan(106);

    // 100 m up at 12 percent, then level.
    const hill = profile((m) => 100 + 0.12 * Math.min(Math.max(m - 200, 0), 833));
    const climb = network({ at: range(0, 1400) });
    setHeights(climb, hill);
    const h = heights(climb);
    expect(h.at(-1)! - h[0]).toBeCloseTo(100, 0);
    expect(steepest(h)).toBeGreaterThan(0.115);
    expect(steepest(h)).toBeLessThan(0.125);
  });

  it("trusts what lies below the road more than what stands above it", () => {
    const [up, down] = [12, -12].map((bump) => {
      const fc = network({ at: range(0, 800) });
      setHeights(
        fc,
        profile((m) => (Math.abs(m - 400) <= 40 ? 100 + bump : 100))
      );
      return Math.abs(heights(fc)[20] - 100);
    });
    expect(up).toBeLessThan(down);
  });

  it.each(["bridge", "tunnel"])("runs a %s straight from end to end", (kind) => {
    const between = kind === "bridge" ? 40 : 180;
    const model = profile((m) => (m > 200 && m < 500 ? between : 100 + (m >= 500 ? 30 : 0)));
    const fc = network(
      { at: range(0, 200) },
      { at: range(200, 500, 50), tags: { [kind]: "yes" } },
      { at: range(500, 700) }
    );
    setHeights(fc, model);
    const h = heights(fc, 1);
    const line = h.map((_, i) => h[0] + ((h.at(-1)! - h[0]) * i) / (h.length - 1));
    for (const [i, v] of h.entries()) expect(v).toBeCloseTo(line[i], 0);
    expect(h[0]).toBeGreaterThan(99);
    expect(h.at(-1)).toBeLessThan(131);
  });

  it("does not take bridge=no for a bridge", () => {
    const fc = network({ at: range(0, 400), tags: { bridge: "no" } });
    setHeights(
      fc,
      profile((m) => 100 + m / 20)
    );
    expect(heights(fc)[10]).toBeCloseTo(110, 0);
  });

  it("gives a junction the same height on every road through it", () => {
    const fc = network({ at: range(0, 200) }, { at: range(200, 400) });
    setHeights(
      fc,
      profile((m) => 100 + 10 * Math.sin(m / 15))
    );
    expect(heights(fc, 0).at(-1)).toBe(heights(fc, 1)[0]);
  });

  it("fills in single points the model does not know from their neighbours", () => {
    const fc = network({ at: range(0, 4000) });
    setHeights(
      fc,
      profile((m) => (Math.abs(m - 2000) < 5 ? Number.NaN : 100 + m / 100))
    );
    expect(heights(fc)[100]).toBeCloseTo(120, 0);
  });

  it("refuses an area the model does not cover, and changes nothing", () => {
    const fc = network({ at: range(0, 200) });
    const before = JSON.stringify(fc);
    expect(() => setHeights(fc, () => Number.NaN)).toThrow("does not cover");
    expect(JSON.stringify(fc)).toBe(before);
  });
});

describe("addHeightsToFile", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-heights-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("rewrites the file with the model's heights, and can be run again", async () => {
    const file = path.join(dir, "network.geojson");
    fs.writeFileSync(file, JSON.stringify(network({ at: range(0, 200) })));
    const { fetchRange } = fakeModel(() => 321);
    await addHeightsToFile(file, { cacheDir: dir, fetchRange });
    const first = fs.readFileSync(file, "utf8");
    expect(heights(JSON.parse(first))).toEqual(range(0, 200).map(() => 321));
    await addHeightsToFile(file, { cacheDir: dir, fetchRange });
    expect(fs.readFileSync(file, "utf8")).toBe(first);
  });

  it("leaves the file alone when the download fails", async () => {
    const file = path.join(dir, "network.geojson");
    const before = JSON.stringify(network({ at: range(0, 200) }));
    fs.writeFileSync(file, before);
    const fetchRange = async () => {
      throw new Error("offline");
    };
    await expect(addHeightsToFile(file, { cacheDir: dir, fetchRange })).rejects.toThrow("offline");
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(fs.readdirSync(dir)).toEqual(["network.geojson"]);
  });
});
