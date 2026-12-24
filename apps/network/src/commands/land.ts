import fs from "fs";
import path from "path";
import readline from "readline";
import type { Feature, LineString, Polygon, Position } from "geojson";
import { osmium, checkOsmiumAvailable } from "../docker.js";
import { resolveRegion, regionCacheName, type Bbox } from "../regions.js";
import { parseSeqLine } from "./buildings.js";
import { clipLine } from "./clip.js";
import { download, getCachePath } from "./download.js";
import { extract } from "./extract.js";

/**
 * Optional ground for the UI's map: water, parks, woods, business areas and
 * airfields, from the same extract as the roads.
 *
 *   extract (cached) -> tags-filter -> export (GeoJSON sequence, streamed) ->
 *   clip, simplify -> one GeoJSON file, `land.geojson`
 *
 * One file, unlike the buildings: a whole city has a few thousand of these
 * shapes. Its features are in the order to draw them, and each has only a
 * `kind`. The sea is not in it, since OpenStreetMap maps it as a coastline and
 * not as an area.
 */

export const LAND_FILE = "land.geojson";
export const DEFAULT_LAND_OUTPUT = `apps/simulator/data/${LAND_FILE}`;

/** Areas, in the order to draw them: a lake lies on its park, not under it. */
export const AREA_KINDS = ["built", "park", "wood", "water", "paved"] as const;
/** Lines, drawn over the areas. */
export const LINE_KINDS = ["stream", "river", "taxiway", "runway"] as const;

export type LandKind = (typeof AREA_KINDS)[number] | (typeof LINE_KINDS)[number];
export type LandFeature = Feature<Polygon | LineString, { kind: LandKind }>;

/** Which tag values make which kind of area. The first match counts. */
const AREA_TAGS: [LandKind, Record<string, readonly string[]>][] = [
  [
    "water",
    {
      natural: ["water"],
      landuse: ["reservoir", "basin"],
      waterway: ["riverbank", "dock"],
    },
  ],
  ["paved", { aeroway: ["runway", "taxiway", "apron"] }],
  ["wood", { natural: ["wood"], landuse: ["forest"] }],
  [
    "park",
    {
      leisure: ["park", "garden", "golf_course", "nature_reserve", "recreation_ground"],
      landuse: ["recreation_ground", "village_green", "cemetery", "grass", "meadow"],
      natural: ["grassland", "scrub", "heath", "wetland"],
      boundary: ["national_park"],
    },
  ],
  [
    "built",
    {
      landuse: ["industrial", "commercial", "retail", "railway"],
      aeroway: ["aerodrome"],
    },
  ],
];

const LINE_TAGS: [LandKind, Record<string, readonly string[]>][] = [
  ["river", { waterway: ["river", "canal"] }],
  ["stream", { waterway: ["stream"] }],
  ["runway", { aeroway: ["runway"] }],
  ["taxiway", { aeroway: ["taxiway"] }],
];

/** Shapes smaller than this are specks at any zoom. */
const MIN_AREA_M2 = 100;
/** How far a simplified outline may stray, in degrees: about a metre. */
const TOLERANCE = 1e-5;
const M_PER_DEGREE = 111_320;

export function landKind(
  tags: Record<string, unknown>,
  geometry: "Polygon" | "LineString"
): LandKind | null {
  // What runs in a pipe or a tunnel is not on the ground.
  if (geometry === "LineString" && tags.tunnel !== undefined && tags.tunnel !== "no") return null;
  for (const [kind, wanted] of geometry === "Polygon" ? AREA_TAGS : LINE_TAGS) {
    for (const [key, values] of Object.entries(wanted)) {
      if (values.includes(String(tags[key]))) return kind;
    }
  }
  return null;
}

/** The part of a closed ring inside the box (Sutherland-Hodgman), or null. */
export function clipRing(ring: Position[], [w, s, e, n]: Bbox): Position[] | null {
  // The ring without the point that closes it.
  let points = ring.slice(0, -1);
  const sides: [axis: 0 | 1, limit: number, sign: 1 | -1][] = [
    [0, w, 1],
    [0, e, -1],
    [1, s, 1],
    [1, n, -1],
  ];
  for (const [axis, limit, sign] of sides) {
    const kept: Position[] = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[(i + points.length - 1) % points.length];
      const b = points[i];
      const aIn = (a[axis] - limit) * sign >= 0;
      const bIn = (b[axis] - limit) * sign >= 0;
      if (aIn !== bIn) {
        const t = (limit - a[axis]) / (b[axis] - a[axis]);
        const other = a[1 - axis] + (b[1 - axis] - a[1 - axis]) * t;
        kept.push(axis === 0 ? [limit, other] : [other, limit]);
      }
      if (bIn) kept.push(b);
    }
    points = kept;
  }
  return points.length < 3 ? null : [...points, points[0]];
}

/** Drops the points of a line that lie within `tolerance` of it (Douglas-Peucker). */
export function simplifyLine(line: Position[], tolerance = TOLERANCE): Position[] {
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const open: [number, number][] = [[0, line.length - 1]];
  for (let span = open.pop(); span; span = open.pop()) {
    const [from, to] = span;
    const [ax, ay] = line[from];
    const dx = line[to][0] - ax;
    const dy = line[to][1] - ay;
    const length2 = dx * dx + dy * dy;
    let far = tolerance * tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const px = line[i][0] - ax;
      const py = line[i][1] - ay;
      const t = length2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / length2)) : 0;
      const d2 = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (d2 > far) {
        far = d2;
        at = i;
      }
    }
    if (at < 0) continue;
    keep[at] = 1;
    open.push([from, at], [at, to]);
  }
  return line.filter((_, i) => keep[i]);
}

/** Area of a closed ring in square metres, flat, which is close enough to drop specks. */
function ringArea(ring: Position[]): number {
  let twice = 0;
  for (let i = 0; i + 1 < ring.length; i++) {
    twice += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  }
  const perLon = M_PER_DEGREE * Math.cos((ring[0][1] * Math.PI) / 180);
  return (Math.abs(twice) / 2) * M_PER_DEGREE * perLon;
}

/** Six decimals are a tenth of a metre. */
const round = (line: Position[]): Position[] =>
  line.map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6]);

function clipPolygon(rings: Position[][], bbox: Bbox): Position[][] | null {
  const kept: Position[][] = [];
  for (const [i, ring] of rings.entries()) {
    const clipped = clipRing(ring, bbox);
    const simple = clipped && simplifyLine(clipped);
    if (simple && simple.length >= 4 && ringArea(simple) >= MIN_AREA_M2) kept.push(round(simple));
    // Without its outline there is nothing for the holes to be in.
    else if (i === 0) return null;
  }
  return kept;
}

/** The ground shapes in one exported OSM feature, clipped to the box. */
export function landFeatures(feature: Feature, bbox: Bbox): LandFeature[] {
  const { geometry } = feature;
  const tags = feature.properties ?? {};
  if (geometry?.type === "Polygon" || geometry?.type === "MultiPolygon") {
    const kind = landKind(tags, "Polygon");
    if (!kind) return [];
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    return polygons.flatMap((rings) => {
      const coordinates = clipPolygon(rings, bbox);
      if (!coordinates) return [];
      return [
        { type: "Feature", properties: { kind }, geometry: { type: "Polygon", coordinates } },
      ];
    });
  }
  if (geometry?.type === "LineString") {
    const kind = landKind(tags, "LineString");
    if (!kind) return [];
    return clipLine(geometry.coordinates, bbox).map((piece) => ({
      type: "Feature",
      properties: { kind },
      geometry: { type: "LineString", coordinates: round(simplifyLine(piece)) },
    }));
  }
  return [];
}

export function buildLandFilterArgs(opts: { input: string; output: string }): string[] {
  const values = new Map<string, Set<string>>();
  for (const [, tags] of [...AREA_TAGS, ...LINE_TAGS]) {
    for (const [key, wanted] of Object.entries(tags)) {
      const all = values.get(key) ?? new Set();
      for (const value of wanted) all.add(value);
      values.set(key, all);
    }
  }
  return [
    "tags-filter",
    path.basename(opts.input),
    ...[...values].map(([key, all]) => `wr/${key}=${[...all].join(",")}`),
    "-o",
    path.basename(opts.output),
    "--overwrite",
  ];
}

export function buildLandExportArgs(opts: { input: string; output: string }): string[] {
  return [
    "export",
    path.basename(opts.input),
    "--geometry-types=polygon,linestring",
    "--output-format=geojsonseq",
    "--format-option=print_record_separator=false",
    "-o",
    path.basename(opts.output),
    "--overwrite",
  ];
}

/** Reads a GeoJSON sequence of OSM features and writes the ground file. Returns its shapes. */
export async function writeLand(seqPath: string, output: string, bbox: Bbox): Promise<number> {
  const order: readonly LandKind[] = [...AREA_KINDS, ...LINE_KINDS];
  const features: LandFeature[] = [];
  const lines = readline.createInterface({
    input: fs.createReadStream(seqPath, "utf8"),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    const feature = parseSeqLine(line);
    if (feature) features.push(...landFeatures(feature as unknown as Feature, bbox));
  }
  features.sort((a, b) => order.indexOf(a.properties.kind) - order.indexOf(b.properties.kind));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify({ type: "FeatureCollection", features }));
  return features.length;
}

/** Filters and exports `input` (a bbox extract) into the ground file at `output`. */
export async function buildLand(opts: {
  input: string;
  output: string;
  bbox: Bbox;
}): Promise<number> {
  const dir = path.dirname(opts.input);
  const name = path.basename(opts.input, ".osm.pbf");
  const filtered = path.join(dir, `${name}-land.osm.pbf`);
  const sequence = path.join(dir, `${name}-land.geojson`);
  osmium(buildLandFilterArgs({ input: opts.input, output: filtered }), dir);
  osmium(buildLandExportArgs({ input: filtered, output: sequence }), dir);
  return writeLand(sequence, opts.output, opts.bbox);
}

export interface LandOptions {
  region?: string;
  bbox?: Bbox;
  geofabrik?: string;
  output?: string;
  force?: boolean;
  cacheDir: string;
}

export async function land(opts: LandOptions): Promise<number> {
  checkOsmiumAvailable();
  const region = resolveRegion({ region: opts.region, bbox: opts.bbox, geofabrik: opts.geofabrik });
  const output = opts.output ?? DEFAULT_LAND_OUTPUT;
  const input = path.join(opts.cacheDir, `${regionCacheName(opts.region, region)}.osm.pbf`);

  console.log(`\nPreparing water, parks and land use: ${region.label}\n`);
  await download({ geofabrik: region.geofabrik, cacheDir: opts.cacheDir, force: opts.force });
  extract({
    input: getCachePath(region.geofabrik, opts.cacheDir),
    output: input,
    bbox: region.bbox,
  });
  const shapes = await buildLand({ input, output, bbox: region.bbox });
  const kb = Math.round(fs.statSync(output).size / 1024);
  console.log(`\nGround ready: ${output}, ${shapes.toLocaleString()} shapes, ${kb} KB\n`);
  return shapes;
}
