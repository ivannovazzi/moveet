import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_EYES, difference, readToken } from "@/test/color";

/** Water and green are what a city is recognised by, and the roads lie on top of them. */
const read = (file: string) => readFileSync(`${import.meta.dirname}/${file}`, "utf8");
const tokens = read("tokens.css");
const plain = readToken(read("../index.css"), "--color-map-ground");
const land = (kind: string) => readToken(tokens, `--color-map-land-${kind}`);
const lightness = (name: string) =>
  Number(tokens.match(new RegExp(`${name}: oklch\\((\\S+)`))?.[1]);

describe.each(["park", "wood", "water"])("the colour of %s", (kind) => {
  it("is found on the plain map at a glance", () => {
    expect(difference(land(kind), plain)).toBeGreaterThanOrEqual(8);
    for (const eyes of ALL_EYES) {
      expect(difference(land(kind), plain, eyes)).toBeGreaterThanOrEqual(6);
    }
  });

  it("is darker than the smallest road", () => {
    expect(lightness(`--color-map-land-${kind}`)).toBeLessThan(lightness("--color-map-road-minor"));
  });

  it("is nothing like a traffic colour or a vehicle", () => {
    const above = [
      "traffic-free",
      "traffic-slow",
      "traffic-heavy",
      "traffic-jam",
      "traffic-closed",
    ].concat(["car", "truck", "motorcycle", "ambulance", "bus"].map((type) => `vehicle-${type}`));
    for (const name of above) {
      const color = readToken(tokens, `--color-${name}`);
      expect(difference(land(kind), color), name).toBeGreaterThan(20);
      for (const eyes of ALL_EYES) {
        expect(difference(land(kind), color, eyes), `${name}, ${eyes}`).toBeGreaterThanOrEqual(8);
      }
    }
  });
});
