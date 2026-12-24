import { describe, expect, it } from "vitest";
import { type LatLng, MAX_CORNERS, simplifyPath } from "../utils/simplifyPath";

const M = 1 / 111_320;
const at = (north: number, east: number): LatLng => [north * M, east * M];

describe("simplifyPath", () => {
  it("drops what lies on the way", () => {
    expect(simplifyPath(at(0, 0), [at(10, 0), at(20, 0.1)], at(30, 0))).toEqual([]);
  });

  it("keeps a corner", () => {
    expect(simplifyPath(at(0, 0), [at(10, 0), at(20, 0)], at(20, 15))).toEqual([at(20, 0)]);
  });

  it("keeps the end of a street the vehicle turned around in", () => {
    expect(simplifyPath(at(0, 0), [at(30, 0)], at(10, 0))).toEqual([at(30, 0)]);
  });

  it("keeps the most telling corners of a long drive, in order", () => {
    const zigzag = Array.from({ length: 40 }, (_, i) => at(i * 50, i % 2 ? 60 : 0));
    const path = simplifyPath(at(-50, 0), zigzag, at(2050, 0));
    expect(path).toHaveLength(MAX_CORNERS);
    expect(path).toEqual([...path].sort((a, b) => a[0] - b[0]));
  });
});
