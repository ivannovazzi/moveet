import fs from "fs";
import path from "path";
import type { FeatureCollection } from "geojson";
import { checkOsmiumAvailable, osmium } from "./docker.js";
import type { Bbox } from "./regions.js";
import { download, getCachePath } from "./commands/download.js";
import { extract } from "./commands/extract.js";
import { filter, DEFAULT_ROAD_CLASSES } from "./commands/filter.js";
import { exportNetwork } from "./commands/export.js";
import { clipNetworkFile } from "./commands/clip.js";
import { prune } from "./commands/prune.js";
import { validate, type ValidationReport } from "./commands/validate.js";
import {
  buildBuildingsExportArgs,
  buildBuildingsFilterArgs,
  tileBuildings,
  writeBuildingTiles,
} from "./commands/buildings.js";
import { BuildingTileBuilder } from "./commands/buildingTiles.js";
import { buildLand, LAND_FILE } from "./commands/land.js";
import type { RangeFetcher } from "./commands/elevationModel.js";
import { addHeights } from "./commands/heights.js";

/**
 * The whole network pipeline as one call, for programs that build maps
 * themselves (the simulator's map build jobs) rather than through the CLI:
 *
 *   download (cached by ETag) -> extract bbox -> filter roads -> export
 *   GeoJSON, clipped to the bbox -> prune -> validate -> heights -> water, parks
 *   and land use -> optional building tiles
 *
 * The result covers exactly the requested bbox: osmium's extract keeps whole
 * ways that cross the edge, and the export step cuts them back to it.
 *
 * Every step is synchronous (osmium runs through execFileSync), so callers that
 * must stay responsive run this in a child process.
 */

export const BUILD_STEPS = [
  "download",
  "extract",
  "filter",
  "export",
  "prune",
  "validate",
  "heights",
  "land",
  "buildings",
] as const;

export type BuildStep = (typeof BUILD_STEPS)[number];

/** Share of the overall progress each step accounts for (buildings only when requested). */
const STEP_WEIGHTS: Record<BuildStep, number> = {
  download: 0.4,
  extract: 0.15,
  filter: 0.08,
  export: 0.1,
  prune: 0.05,
  validate: 0.04,
  heights: 0.05,
  land: 0.02,
  buildings: 0.16,
};

export interface BuildProgress {
  step: BuildStep;
  /** Overall progress, 0..1. */
  progress: number;
  bytesDownloaded?: number;
  totalBytes?: number;
}

export interface BuildMapOptions {
  /** Geofabrik extract path, e.g. `europe/italy/nord-ovest`. */
  geofabrik: string;
  bbox: Bbox;
  /** Where the country `.pbf` is cached between builds. */
  cacheDir: string;
  /** Scratch directory for this build's intermediate extracts; the caller removes it. */
  workDir: string;
  /** Directory receiving `network.geojson`, `land.geojson` and, optionally, `buildings/`. */
  outDir: string;
  /** Region name stamped into the export metadata and building index. */
  regionName: string;
  /** Also build 3D building tiles (default true). */
  buildings?: boolean;
  classes?: readonly string[];
  /** Replaces the download of heights, for tests. */
  fetchElevation?: RangeFetcher;
  onProgress?: (progress: BuildProgress) => void;
}

export interface BuildMapResult {
  /** GeoJSON features in `network.geojson`. */
  featureCount: number;
  /** `[minLon, minLat, maxLon, maxLat]` of the road geometry, or null when empty. */
  bbox: [number, number, number, number] | null;
  validation: ValidationReport;
  /** Why the roads have no heights, or null when they have them. */
  heightsError: string | null;
  /** Buildings tiled, or null when buildings were not requested. */
  buildingCount: number | null;
}

export const NETWORK_FILE = "network.geojson";
export const BUILDINGS_SUBDIR = "buildings";

/** Feature count and coordinate bbox of a GeoJSON FeatureCollection. */
export function featureStats(fc: FeatureCollection): Pick<BuildMapResult, "featureCount" | "bbox"> {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  const visit = (coords: unknown): void => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number" && typeof coords[1] === "number") {
      const [lon, lat] = coords as [number, number];
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      return;
    }
    for (const c of coords) visit(c);
  };
  for (const feature of fc.features) {
    visit((feature.geometry as { coordinates?: unknown } | null)?.coordinates);
  }
  return {
    featureCount: fc.features.length,
    bbox: minLon === Infinity ? null : [minLon, minLat, maxLon, maxLat],
  };
}

/** Tracks overall progress across the steps that actually run. */
export class ProgressTracker {
  private readonly weights: Partial<Record<BuildStep, number>>;
  private done = 0;

  constructor(
    steps: readonly BuildStep[],
    private readonly emit: (progress: BuildProgress) => void = () => {}
  ) {
    const total = steps.reduce((sum, s) => sum + STEP_WEIGHTS[s], 0);
    this.weights = Object.fromEntries(steps.map((s) => [s, STEP_WEIGHTS[s] / total]));
  }

  /** Reports `fraction` (0..1) of `step`, on top of every step already completed. */
  report(step: BuildStep, fraction: number, extra: Partial<BuildProgress> = {}): void {
    const weight = this.weights[step] ?? 0;
    const progress = Math.min(1, this.done + weight * Math.min(1, Math.max(0, fraction)));
    this.emit({ step, progress: Math.round(progress * 1000) / 1000, ...extra });
  }

  /** Marks `step` finished: later reports start from its end. */
  complete(step: BuildStep): void {
    this.done += this.weights[step] ?? 0;
  }
}

/**
 * Lets queued I/O (progress messages to a parent process) go out between the
 * synchronous steps instead of all at once at the end.
 */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

type RunStep = <T>(step: BuildStep, fn: () => T | Promise<T>) => Promise<T>;

/** Announces a step, runs it, and counts it done. */
function stepRunner(tracker: ProgressTracker): RunStep {
  return async (step, fn) => {
    tracker.report(step, 0);
    await tick();
    const value = await fn();
    tracker.complete(step);
    return value;
  };
}

/** Downloads the country file (or finds it cached) and cuts the bbox out of it. */
async function cutExtract(
  opts: Pick<BuildMapOptions, "geofabrik" | "bbox" | "cacheDir" | "workDir">,
  tracker: ProgressTracker,
  run: RunStep
): Promise<string> {
  // Download: report bytes at most a few times a second.
  let lastReport = 0;
  await run("download", () =>
    download({
      geofabrik: opts.geofabrik,
      cacheDir: opts.cacheDir,
      onProgress: (received, total) => {
        const now = Date.now();
        if (now - lastReport < 250) return;
        lastReport = now;
        tracker.report("download", total > 0 ? received / total : 0, {
          bytesDownloaded: received,
          ...(total > 0 ? { totalBytes: total } : {}),
        });
      },
    })
  );

  // Intermediates live in the build's own scratch dir, never in the shared cache.
  const pbfCountry = getCachePath(opts.geofabrik, opts.cacheDir);
  const pbfExtracted = path.join(opts.workDir, "extract.osm.pbf");

  // osmium resolves file arguments against one workdir, so the country file is
  // linked next to the intermediates instead of read across directories. The
  // target must be absolute: a relative one resolves from the link's own
  // directory and dangles when the cache dir is relative (e.g. ./data/maps).
  const pbfLinked = path.join(opts.workDir, "country.osm.pbf");
  fs.rmSync(pbfLinked, { force: true });
  try {
    fs.symlinkSync(path.resolve(pbfCountry), pbfLinked);
  } catch {
    fs.copyFileSync(pbfCountry, pbfLinked);
  }
  await run("extract", () => extract({ input: pbfLinked, output: pbfExtracted, bbox: opts.bbox }));
  return pbfExtracted;
}

/**
 * Makes only `land.geojson`, for a map that was built without it. Returns the
 * number of its shapes.
 */
export async function buildMapLand(
  opts: Omit<BuildMapOptions, "regionName" | "buildings" | "classes">
): Promise<number> {
  checkOsmiumAvailable();
  const tracker = new ProgressTracker(["download", "extract", "land"], opts.onProgress);
  const run = stepRunner(tracker);
  fs.mkdirSync(opts.workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });
  const input = await cutExtract(opts, tracker, run);
  const shapes = await run("land", () =>
    buildLand({ input, output: path.join(opts.outDir, LAND_FILE), bbox: opts.bbox })
  );
  tracker.report("land", 1);
  return shapes;
}

/** Runs the pipeline. Throws on any failed step; partial output is the caller's to remove. */
export async function buildMap(opts: BuildMapOptions): Promise<BuildMapResult> {
  checkOsmiumAvailable();
  const withBuildings = opts.buildings ?? true;
  const steps = BUILD_STEPS.filter((s) => withBuildings || s !== "buildings");
  const tracker = new ProgressTracker(steps, opts.onProgress);
  const run = stepRunner(tracker);
  const classes = [...(opts.classes ?? DEFAULT_ROAD_CLASSES)];

  fs.mkdirSync(opts.workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  const pbfRoads = path.join(opts.workDir, "roads.osm.pbf");
  const output = path.join(opts.outDir, NETWORK_FILE);

  const pbfExtracted = await cutExtract(opts, tracker, run);
  await run("filter", () => filter({ input: pbfExtracted, output: pbfRoads, classes }));
  await run("export", () => {
    exportNetwork({ input: pbfRoads, output, region: opts.regionName, bbox: opts.bbox, classes });
    // The CLI's sidecar metadata; the library keeps its own meta.json.
    fs.rmSync(`${output}.meta.json`, { force: true });
    clipNetworkFile(output, opts.bbox);
  });
  await run("prune", () => prune(output));

  const { validation, network } = await run("validate", () => {
    const report = validate(output);
    if (report.totalEdges === 0) throw new Error("No roads found in the requested area");
    if (!report.passed) {
      throw new Error(
        `Network validation failed: largest component ${report.largestComponentPct}% of ` +
          `${report.totalNodes} nodes, ${report.isolatedNodes} isolated`
      );
    }
    const fc = JSON.parse(fs.readFileSync(output, "utf8")) as FeatureCollection;
    return { validation: report, network: fc };
  });

  // The roads are what the map is for, so they do not wait for a second server.
  const heightsError = await run("heights", async () => {
    try {
      await addHeights(network, {
        cacheDir: opts.cacheDir,
        fetchRange: opts.fetchElevation,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`No heights: ${reason}`);
      return reason;
    }
    fs.writeFileSync(output, JSON.stringify(network));
    return null;
  });

  await run("land", () =>
    buildLand({
      input: pbfExtracted,
      output: path.join(opts.outDir, LAND_FILE),
      bbox: opts.bbox,
    })
  );

  let buildingCount: number | null = null;
  if (withBuildings) {
    buildingCount = await run("buildings", async () => {
      const pbfBuildings = path.join(opts.workDir, "buildings.osm.pbf");
      const seqBuildings = path.join(opts.workDir, "buildings.geojson");
      osmium(buildBuildingsFilterArgs({ input: pbfExtracted, output: pbfBuildings }), opts.workDir);
      tracker.report("buildings", 0.3);
      await tick();
      osmium(buildBuildingsExportArgs({ input: pbfBuildings, output: seqBuildings }), opts.workDir);
      tracker.report("buildings", 0.6);
      await tick();
      const builder = await tileBuildings(seqBuildings, new BuildingTileBuilder(), opts.bbox);
      const dir = path.join(opts.outDir, BUILDINGS_SUBDIR);
      return writeBuildingTiles(dir, builder, opts.regionName).buildings;
    });
  }

  tracker.report(steps[steps.length - 1], 1);
  return { ...featureStats(network), validation, heightsError, buildingCount };
}
