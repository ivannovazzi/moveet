import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeModel } from "./elevationFiles.fixture.js";
import { columnsAt, fetchRange, fileName, loadElevation } from "./elevationModel.js";

let cacheDir: string;
beforeEach(() => {
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-elevation-"));
});
afterEach(() => {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

/** A plane, which interpolation between grid points reproduces exactly. */
const plane = (lon: number, lat: number) => 100 + 50 * lon + 20 * lat;

describe("the files of the model", () => {
  it("are named after their south-west corner", () => {
    expect(fileName(45, 9)).toBe("Copernicus_DSM_COG_10_N45_00_E009_00_DEM");
    expect(fileName(-2, 36)).toBe("Copernicus_DSM_COG_10_S02_00_E036_00_DEM");
    expect(fileName(0, -100)).toBe("Copernicus_DSM_COG_10_N00_00_W100_00_DEM");
  });

  it("have fewer columns towards the poles, the same on both sides of the equator", () => {
    expect([0, 49, 50, 60, 70, 80, 85].map(columnsAt)).toEqual([
      3600, 3600, 2400, 1800, 1200, 720, 360,
    ]);
    expect([-1, -50, -51, -61].map(columnsAt)).toEqual([3600, 3600, 2400, 1800]);
  });
});

describe("loadElevation", () => {
  it.each([
    ["inside a file", 9.65, 45.7],
    ["on a whole degree", 9, 45],
    ["south of the equator, west of Greenwich", -70.123, -33.456],
    ["with fewer columns", 10.123, 55.678],
    ["between two files side by side", 9.99995, 45.7],
    ["between two files one above the other", 9.65, 45.00001],
  ])("reads the height of a place %s", async (_where, lon, lat) => {
    const { fetchRange: get } = fakeModel(plane);
    const heightAt = await loadElevation([[lon, lat]], {
      cacheDir,
      fetchRange: get,
    });
    expect(heightAt(lon, lat)).toBeCloseTo(plane(lon, lat), 2);
  });

  it("downloads only what lies under the places, and nothing the second time", async () => {
    const model = fakeModel(plane);
    const places = [
      [9.62, 45.7],
      [9.63, 45.71],
    ];
    await loadElevation(places, { cacheDir, fetchRange: model.fetchRange });
    // The third column and second row of blocks, after the start of the file.
    expect(model.requests).toEqual(["N45E009 0", "N45E009 70000000"]);

    const heightAt = await loadElevation(places, {
      cacheDir,
      fetchRange: model.fetchRange,
    });
    expect(model.requests).toHaveLength(2);
    expect(heightAt(9.62, 45.7)).toBeCloseTo(plane(9.62, 45.7), 2);
  });

  it("downloads a piece again when the cached one is damaged", async () => {
    const model = fakeModel(plane);
    await loadElevation([[9.62, 45.7]], {
      cacheDir,
      fetchRange: model.fetchRange,
    });
    const dir = path.join(cacheDir, "elevation");
    for (const name of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, name), "broken");
    const heightAt = await loadElevation([[9.62, 45.7]], {
      cacheDir,
      fetchRange: model.fetchRange,
    });
    expect(model.requests).toHaveLength(4);
    expect(heightAt(9.62, 45.7)).toBeCloseTo(plane(9.62, 45.7), 2);
  });

  it("keeps the cache below its limit", async () => {
    const { fetchRange: get } = fakeModel(plane);
    await loadElevation([[9.62, 45.7]], {
      cacheDir,
      fetchRange: get,
      maxCacheBytes: 70_000,
    });
    const dir = path.join(cacheDir, "elevation");
    const total = fs
      .readdirSync(dir)
      .reduce((sum, f) => sum + fs.statSync(path.join(dir, f)).size, 0);
    expect(total).toBeLessThanOrEqual(70_000);
  });

  it("knows no height where the model has no file, and uses the other side at its edge", async () => {
    const { fetchRange: get } = fakeModel(plane, { missing: ["N45E010"] });
    const places = [
      [10.5, 45.7],
      [9.99995, 45.7],
    ];
    const heightAt = await loadElevation(places, { cacheDir, fetchRange: get });
    expect(heightAt(10.5, 45.7)).toBeNaN();
    expect(heightAt(9.99995, 45.7)).toBeCloseTo(plane(9.99995, 45.7), 1);
  });

  it("refuses a file it does not know how to read", async () => {
    const { fetchRange: get } = fakeModel(plane, { tags: { 259: 5 } });
    await expect(loadElevation([[9.62, 45.7]], { cacheDir, fetchRange: get })).rejects.toThrow(
      "Elevation file with compression 5"
    );
  });

  it("passes on a failed download", async () => {
    const get = vi.fn(async () => {
      throw new Error("fetch failed");
    });
    await expect(loadElevation([[9.62, 45.7]], { cacheDir, fetchRange: get })).rejects.toThrow(
      "fetch failed"
    );
  });

  it("refuses an area that would take a very large download, before asking for any of it", async () => {
    const { fetchRange: get, requests } = fakeModel(plane);
    const places = Array.from({ length: 400 }, (_, i) => [
      (i % 20) / 2,
      40 + Math.floor(i / 20) / 2,
    ]);
    await expect(loadElevation(places, { cacheDir, fetchRange: get })).rejects.toThrow("too large");
    expect(requests).toEqual([]);
  });
});

describe("fetchRange", () => {
  const signal = new AbortController().signal;
  const answer = (body: string | null, status: number) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status }))
    );

  it("asks for the range alone and follows no redirect", async () => {
    answer("abcd", 206);
    expect(Buffer.from((await fetchRange("https://x.test/a", 4, 7, signal))!).toString()).toBe(
      "abcd"
    );
    expect(fetch).toHaveBeenCalledWith(
      "https://x.test/a",
      expect.objectContaining({
        redirect: "error",
        headers: expect.objectContaining({ Range: "bytes=4-7" }),
      })
    );
  });

  it("takes a missing file for no data, anything else for an error", async () => {
    answer("", 404);
    expect(await fetchRange("https://x.test/a", 0, 3, signal)).toBeNull();
    answer("whole file", 200);
    await expect(fetchRange("https://x.test/a", 0, 3, signal)).rejects.toThrow("HTTP 200");
    answer("", 503);
    await expect(fetchRange("https://x.test/a", 0, 3, signal)).rejects.toThrow("HTTP 503");
  });

  it("stops reading an answer that is longer than asked for", async () => {
    answer("abcdefgh", 206);
    await expect(fetchRange("https://x.test/a", 0, 3, signal)).rejects.toThrow("more than asked");
  });
});
