import { describe, expect, it } from "vitest";
import type { Road } from "@/types";
import { placeName, streetNear } from "./streetNames";

const road = (name: string, ...streets: [number, number][][]): Road =>
  ({ name, nodeIds: new Set(), streets }) as unknown as Road;

// Streets are [lng, lat]; the positions asked about are [lat, lng].
const ROADS = [
  road("First Avenue", [
    [36.8, -1.29],
    [36.82, -1.29],
  ]),
  road("Second Avenue", [
    [36.8, -1.28],
    [36.82, -1.28],
  ]),
];

describe("streetNear", () => {
  it("names the street the point lies on, between its vertices too", () => {
    expect(streetNear(ROADS, [-1.2901, 36.81])).toBe("First Avenue");
    expect(streetNear(ROADS, [-1.2802, 36.8107])).toBe("Second Avenue");
  });

  it("names nothing when the closest street is far away", () => {
    expect(streetNear(ROADS, [-1.2, 36.81])).toBeNull();
    expect(streetNear([], [-1.29, 36.81])).toBeNull();
  });
});

describe("placeName", () => {
  it("prefers the label, then the street, then the coordinates", () => {
    expect(placeName(ROADS, [-1.2901, 36.81], "Depot")).toBe("Depot");
    expect(placeName(ROADS, [-1.2901, 36.81])).toBe("First Avenue");
    expect(placeName([], [-1.2901, 36.81])).toBe("-1.2901, 36.8100");
  });
});
