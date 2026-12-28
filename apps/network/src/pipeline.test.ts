import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureCollection } from "geojson";

const calls: string[] = [];

vi.mock("./docker.js", () => ({
  checkOsmiumAvailable: vi.fn(),
  osmium: vi.fn((args: string[], workdir: string) => {
    calls.push(`osmium ${args[0]}`);
    // The buildings export writes a GeoJSON sequence the tiler then reads.
    const out = args[args.indexOf("-o") + 1];
    if (args[0] === "export") {
      fs.writeFileSync(
        path.join(workdir, out),
        `${JSON.stringify({
          type: "Feature",
          properties: { building: "yes" },
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [9.65, 45.69],
                [9.6501, 45.69],
                [9.6501, 45.6901],
                [9.65, 45.69],
              ],
            ],
          },
        })}\n`
      );
    }
  }),
}));

vi.mock("./commands/download.js", async (orig) => ({
  ...(await orig<typeof import("./commands/download.js")>()),
  download: vi.fn(async (opts: { onProgress?: (r: number, t: number) => void }) => {
    calls.push("download");
    opts.onProgress?.(50, 100);
    return "";
  }),
}));
let extractedInput: string | undefined;
vi.mock("./commands/extract.js", () => ({
  extract: vi.fn((opts: { input: string }) => {
    calls.push("extract");
    extractedInput = fs.readFileSync(opts.input, "utf8");
  }),
}));
vi.mock("./commands/filter.js", async (orig) => ({
  ...(await orig<typeof import("./commands/filter.js")>()),
  filter: vi.fn(() => calls.push("filter")),
}));

const ROADS: FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { highway: "primary" },
      geometry: {
        type: "LineString",
        coordinates: [
          [9.65, 45.69],
          [9.66, 45.7],
          [9.67, 45.7],
        ],
      },
    },
    {
      type: "Feature",
      properties: { amenity: "cafe" },
      geometry: { type: "Point", coordinates: [9.7, 45.71] },
    },
  ],
};
let exported: FeatureCollection = ROADS;
vi.mock("./commands/export.js", () => ({
  exportNetwork: vi.fn((opts: { output: string }) => {
    calls.push("export");
    fs.writeFileSync(opts.output, JSON.stringify(exported));
    fs.writeFileSync(`${opts.output}.meta.json`, "{}");
  }),
}));

import { fakeModel } from "./commands/elevationFiles.fixture.js";
import {
  buildMap,
  buildMapLand,
  featureStats,
  ProgressTracker,
  type BuildProgress,
} from "./pipeline.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-pipeline-"));
  fs.mkdirSync(path.join(dir, "cache"));
  fs.writeFileSync(path.join(dir, "cache", "europe-italy-latest.osm.pbf"), "pbf");
  calls.length = 0;
  extractedInput = undefined;
  exported = ROADS;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function options(extra: Partial<Parameters<typeof buildMap>[0]> = {}) {
  return {
    geofabrik: "europe/italy",
    bbox: [9.64, 45.68, 9.72, 45.72] as [number, number, number, number],
    cacheDir: path.join(dir, "cache"),
    workDir: path.join(dir, "work"),
    outDir: path.join(dir, "out"),
    regionName: "test",
    fetchElevation: fakeModel(() => 250).fetchRange,
    ...extra,
  };
}

describe("featureStats", () => {
  it("counts features and spans every coordinate", () => {
    expect(featureStats(ROADS)).toEqual({ featureCount: 2, bbox: [9.65, 45.69, 9.7, 45.71] });
    expect(featureStats({ type: "FeatureCollection", features: [] })).toEqual({
      featureCount: 0,
      bbox: null,
    });
  });
});

describe("ProgressTracker", () => {
  it("weights steps and renormalises when buildings are skipped", () => {
    const seen: BuildProgress[] = [];
    const t = new ProgressTracker(["download", "extract"], (p) => seen.push(p));
    t.report("download", 0.5);
    t.complete("download");
    t.report("extract", 1);
    expect(seen.map((p) => p.progress)).toEqual([0.364, 1]);
  });
});

describe("buildMapLand", () => {
  it("makes only the land file, from the same extract", async () => {
    const seen: BuildProgress[] = [];
    await buildMapLand(options({ onProgress: (p) => seen.push(p) }));
    expect(calls).toEqual(["download", "extract", "osmium tags-filter", "osmium export"]);
    expect(fs.readdirSync(path.join(dir, "out"))).toEqual(["land.geojson"]);
    expect(seen.at(-1)).toEqual({ step: "land", progress: 1 });
  });
});

describe("buildMap", () => {
  it("links the country file so it stays readable when the cache dir is relative", async () => {
    await buildMap(options({ cacheDir: path.relative(process.cwd(), path.join(dir, "cache")) }));
    expect(extractedInput).toBe("pbf");
  });

  it("runs every step in order, reports monotonic progress and writes the outputs", async () => {
    const seen: BuildProgress[] = [];
    const result = await buildMap(options({ onProgress: (p) => seen.push(p) }));

    expect(calls).toEqual([
      "download",
      "extract",
      "filter",
      "export",
      // The land, then the buildings.
      "osmium tags-filter",
      "osmium export",
      "osmium tags-filter",
      "osmium export",
    ]);
    expect(result).toMatchObject({ featureCount: 2, buildingCount: 1 });
    expect(result.validation.passed).toBe(true);
    expect(fs.existsSync(path.join(dir, "out", "network.geojson"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "out", "network.geojson.meta.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "out", "land.geojson"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "out", "buildings", "index.json"))).toBe(true);

    const progress = seen.map((p) => p.progress);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(1);
    expect(new Set(seen.map((p) => p.step))).toEqual(
      new Set([
        "download",
        "extract",
        "filter",
        "export",
        "prune",
        "validate",
        "heights",
        "land",
        "buildings",
      ])
    );
    expect(seen.find((p) => p.bytesDownloaded !== undefined)).toMatchObject({
      bytesDownloaded: 50,
      totalBytes: 100,
    });
  });

  it("gives the roads their heights", async () => {
    const result = await buildMap(options());
    expect(result.heightsError).toBeNull();
    const { features } = JSON.parse(
      fs.readFileSync(path.join(dir, "out", "network.geojson"), "utf8")
    ) as FeatureCollection;
    expect(features[0].geometry).toMatchObject({
      coordinates: [
        [9.65, 45.69, 250],
        [9.66, 45.7, 250],
        [9.67, 45.7, 250],
      ],
    });
    expect(result.bbox).toEqual([9.65, 45.69, 9.7, 45.71]);
  });

  it("builds the map without heights when they cannot be downloaded, and says so", async () => {
    const fetchElevation = async () => {
      throw new Error("fetch failed");
    };
    const result = await buildMap(options({ fetchElevation }));
    expect(result).toMatchObject({
      heightsError: "fetch failed",
      featureCount: 2,
      buildingCount: 1,
    });
    expect(fs.readFileSync(path.join(dir, "out", "network.geojson"), "utf8")).toBe(
      JSON.stringify(ROADS)
    );
  });

  it("skips buildings when asked", async () => {
    const seen: BuildProgress[] = [];
    const result = await buildMap(options({ buildings: false, onProgress: (p) => seen.push(p) }));
    expect(result.buildingCount).toBeNull();
    expect(calls.filter((c) => c === "osmium export")).toHaveLength(1);
    expect(fs.existsSync(path.join(dir, "out", "buildings"))).toBe(false);
    expect(seen.at(-1)).toEqual({ step: "land", progress: 1 });
  });

  it("fails when the area has no roads", async () => {
    exported = { type: "FeatureCollection", features: [] };
    await expect(buildMap(options())).rejects.toThrow(/No roads/);
  });
});
