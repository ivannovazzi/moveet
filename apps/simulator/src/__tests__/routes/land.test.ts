import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { createLandRoutes } from "../../routes/land";

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function app(file: string | null) {
  const a = express();
  a.use(createLandRoutes({ file: () => file }));
  return a;
}

describe("GET /land", () => {
  it("answers a map without ground data with an empty collection", async () => {
    const res = await request(app(null)).get("/land");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ type: "FeatureCollection", features: [] });
  });

  it("serves the active map's file, also from under a dot-directory", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-land-"));
    tmpDirs.push(base);
    const dir = path.join(base, ".hidden");
    fs.mkdirSync(dir);
    const land = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { kind: "river" },
          geometry: {
            type: "LineString",
            coordinates: [
              [1, 2],
              [3, 4],
            ],
          },
        },
      ],
    };
    fs.writeFileSync(path.join(dir, "land.geojson"), JSON.stringify(land));
    const res = await request(app(path.join(dir, "land.geojson"))).get("/land");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual(land);
  });
});
