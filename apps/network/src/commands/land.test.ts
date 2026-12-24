import fs from "fs";
import os from "os";
import path from "path";
import type { Feature, Position } from "geojson";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildLandFilterArgs,
  clipRing,
  landFeatures,
  landKind,
  simplifyLine,
  writeLand,
} from "./land.js";
import type { Bbox } from "../regions.js";

const BOX: Bbox = [0, 0, 1, 1];
const square = (from: number, to: number): Position[] => [
  [from, from],
  [to, from],
  [to, to],
  [from, to],
  [from, from],
];
const feature = (properties: Record<string, string>, geometry: Feature["geometry"]): Feature => ({
  type: "Feature",
  properties,
  geometry,
});

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("landKind", () => {
  it.each([
    [{ natural: "water" }, "Polygon", "water"],
    [{ landuse: "reservoir" }, "Polygon", "water"],
    [{ leisure: "park", natural: "wood" }, "Polygon", "wood"],
    [{ boundary: "national_park" }, "Polygon", "park"],
    [{ landuse: "industrial" }, "Polygon", "built"],
    [{ aeroway: "apron" }, "Polygon", "paved"],
    [{ landuse: "residential" }, "Polygon", null],
    [{ waterway: "river" }, "LineString", "river"],
    [{ waterway: "river", tunnel: "no" }, "LineString", "river"],
    [{ waterway: "stream", tunnel: "culvert" }, "LineString", null],
    // osmium hands a closed way over as a line as well as an area.
    [{ leisure: "park" }, "LineString", null],
  ] as const)("reads %o on a %s as %s", (tags, geometry, kind) => {
    expect(landKind(tags, geometry)).toBe(kind);
  });
});

describe("clipRing", () => {
  it("cuts a shape at the box and keeps it closed", () => {
    const clipped = clipRing(square(0.5, 2), BOX);
    expect(clipped).toHaveLength(5);
    expect(clipped?.[0]).toEqual(clipped?.at(-1));
    for (const [x, y] of clipped ?? []) {
      expect(x).toBeGreaterThanOrEqual(0.5);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeLessThanOrEqual(1);
    }
  });

  it("fills the box from a shape around it, and drops one beside it", () => {
    expect(new Set(clipRing(square(-1, 2), BOX)?.map(String))).toEqual(
      new Set(["0,0", "1,0", "1,1", "0,1"])
    );
    expect(clipRing(square(2, 3), BOX)).toBeNull();
  });
});

describe("simplifyLine", () => {
  it("drops what lies on the line and keeps the corners", () => {
    const line = [
      [0, 0],
      [0.5, 0.000001],
      [1, 0],
      [1, 1],
    ];
    expect(simplifyLine(line)).toEqual([line[0], line[2], line[3]]);
  });
});

describe("landFeatures", () => {
  it("splits a multipolygon, keeps its holes and drops specks", () => {
    const shapes = landFeatures(
      feature(
        { natural: "water" },
        {
          type: "MultiPolygon",
          coordinates: [
            [square(0.1, 0.4), square(0.2, 0.3), square(0.25, 0.25001)],
            [square(0.5, 0.50001)],
          ],
        }
      ),
      BOX
    );
    expect(shapes).toHaveLength(1);
    expect(shapes[0].properties).toEqual({ kind: "water" });
    expect(shapes[0].geometry.coordinates).toHaveLength(2);
  });

  it("cuts a river at the edge of the map", () => {
    const [river] = landFeatures(
      feature(
        { waterway: "river", name: "Any" },
        {
          type: "LineString",
          coordinates: [
            [0.5, 0.5],
            [0.5, 1.5],
          ],
        }
      ),
      BOX
    );
    expect(river.geometry.coordinates).toEqual([
      [0.5, 0.5],
      [0.5, 1],
    ]);
  });
});

describe("writeLand", () => {
  it("writes the shapes in the order to draw them", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-land-"));
    tmpDirs.push(dir);
    const line = { type: "LineString" as const, coordinates: square(0.1, 0.2).slice(0, 3) };
    const area = { type: "Polygon" as const, coordinates: [square(0.1, 0.2)] };
    const input = path.join(dir, "land-seq.geojson");
    fs.writeFileSync(
      input,
      [
        feature({ waterway: "river" }, line),
        feature({ natural: "water" }, area),
        feature({ highway: "primary" }, line),
        feature({ leisure: "park" }, area),
      ]
        .map((f) => JSON.stringify(f))
        .join("\n")
    );
    const output = path.join(dir, "out", "land.geojson");
    expect(await writeLand(input, output, BOX)).toBe(3);
    const written = JSON.parse(fs.readFileSync(output, "utf8"));
    expect(written.features.map((f: Feature) => f.properties?.kind)).toEqual([
      "park",
      "water",
      "river",
    ]);
  });
});

describe("buildLandFilterArgs", () => {
  it("asks for each tag once, with all its values", () => {
    const args = buildLandFilterArgs({ input: "/a/in.osm.pbf", output: "/a/out.osm.pbf" });
    const waterway = args.filter((a) => a.startsWith("wr/waterway="));
    expect(waterway).toEqual(["wr/waterway=riverbank,dock,river,canal,stream"]);
    expect(args.slice(0, 2)).toEqual(["tags-filter", "in.osm.pbf"]);
  });
});
