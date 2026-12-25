import { describe, expect, it } from "vitest";
import type { RoadNetwork } from "@/types";
import { RoadNameIndex, placeOnRoad, uprightAngle } from "./roadNamePlacement";

type Feature = RoadNetwork["features"][number];

/** Close to the equator a degree is about 111 km both ways. */
const M = 1 / 111_320;
const ZOOM = 16; // 1.19 m per pixel
const EVERYWHERE = { west: -1, south: -1, east: 1, north: 1 };

function road(name: string | undefined, metres: [number, number][], highway = "residential") {
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates: metres.map(([x, y]) => [x * M, y * M]) },
    properties: { name, highway },
  } as unknown as Feature;
}

const names = (features: Feature[], zoom = ZOOM, box = EVERYWHERE) =>
  new RoadNameIndex(features).place(box, zoom);

describe("RoadNameIndex", () => {
  it("writes a name along the middle of its road", () => {
    const [label, ...rest] = names([
      road("Long Street", [
        [0, 0],
        [300, 0],
      ]),
    ]);
    expect(rest).toHaveLength(0);
    expect(label.text).toBe("Long Street");
    expect(label.position[0] / M).toBeCloseTo(150, 0);
    expect(label.angle).toBeCloseTo(0, 5);
  });

  it("follows the direction of the road", () => {
    const [label] = names([
      road("Rising Street", [
        [0, 0],
        [200, 200],
      ]),
    ]);
    expect(label.angle).toBeCloseTo(45, 0);
  });

  it("leaves out a road too short for its name, until it is seen from closer", () => {
    const short = [
      road("A Rather Long Name", [
        [0, 0],
        [60, 0],
      ]),
    ];
    expect(names(short, 16)).toHaveLength(0);
    expect(names(short, 18)).toHaveLength(1);
  });

  it("writes one name across the pieces a road is mapped in", () => {
    // Neither 70 m piece has room for it; drawn in opposite directions, as data has them.
    const pieces = [
      road("Joined Street", [
        [0, 0],
        [70, 0],
      ]),
      road("Joined Street", [
        [140, 0],
        [70, 0],
      ]),
    ];
    const placed = names(pieces);
    expect(placed).toHaveLength(1);
    expect(placed[0].position[0] / M).toBeCloseTo(70, 0);
  });

  it("does not lay a name around a corner", () => {
    const corner = road("Corner Street", [
      [0, 0],
      [60, 0],
      [60, 60],
    ]);
    expect(names([corner])).toHaveLength(0);
  });

  it("repeats a name along a long road and not on its other carriageway", () => {
    const long = (y: number) =>
      road("Dual Highway", [
        [0, y],
        [2000, y],
      ]);
    const one = names([long(0)]);
    expect(one.length).toBeGreaterThan(2);
    expect(names([long(0), long(20)])).toHaveLength(one.length);
  });

  it("writes the name of a roundabout and its arms once, not on every piece", () => {
    // Two carriageways each way into a ring, all of the same name, at street zoom.
    const ring = Array.from({ length: 9 }, (_, i): [number, number] => [
      40 * Math.cos((i * Math.PI) / 4),
      40 * Math.sin((i * Math.PI) / 4),
    ]);
    const arm = (x: number, y: number) =>
      road("Ring Avenue", [
        [x, y],
        [x + 45, y],
      ]);
    const pieces = [arm(-85, 8), arm(-85, -8), arm(40, 8), arm(40, -8)];
    const sides = ring.slice(1).map((end, i) => road("Ring Avenue", [ring[i], end]));
    expect(names([...pieces, ...sides], 18)).toHaveLength(1);
  });

  it("places only what is near the view, in the same spots wherever the view is", () => {
    const long = [
      road("Long Street", [
        [0, 0],
        [4000, 0],
      ]),
    ];
    const all = names(long).map((l) => l.id);
    const some = names(long, ZOOM, { west: 0, south: -M, east: 1500 * M, north: M });
    expect(some.length).toBeLessThan(all.length);
    for (const label of some) expect(all).toContain(label.id);
  });

  it("skips roads without a name", () => {
    expect(
      names([
        road(undefined, [
          [0, 0],
          [500, 0],
        ]),
        road("", [
          [0, 0],
          [500, 0],
        ]),
      ])
    ).toHaveLength(0);
  });
});

describe("uprightAngle", () => {
  it("never leaves a name upside down, whichever way the map is turned", () => {
    for (let bearing = -180; bearing <= 180; bearing += 15) {
      for (let along = -180; along <= 180; along += 15) {
        const angle = uprightAngle(along, bearing);
        expect(Math.abs(angle)).toBeLessThanOrEqual(90);
        // Still on the road: the direction it has on screen, or its opposite.
        expect(Math.abs(Math.round(angle - along - bearing)) % 180).toBe(0);
      }
    }
  });

  it("runs flatter with the road on a map that leans back", () => {
    expect(uprightAngle(45, 0, 60)).toBeCloseTo((Math.atan(0.5) * 180) / Math.PI, 5);
    // Across the view nothing is foreshortened, and straight away still reads upright.
    expect(uprightAngle(0, 0, 60)).toBeCloseTo(0, 5);
    expect(Math.abs(uprightAngle(90, 0, 60))).toBeCloseTo(90, 5);
  });
});

describe("placeOnRoad", () => {
  const street = (...metres: [number, number][]) =>
    metres.map(([x, y]) => [x * M, y * M] as [number, number]);

  it("puts the name on the road, not beside it", () => {
    // Around three sides of a square: the average of its points lies on none.
    const spot = placeOnRoad([street([0, 400], [0, 0], [400, 0], [400, 400])], 100);
    expect(spot?.position[0] / M).toBeCloseTo(200, 0);
    expect(spot?.position[1] / M).toBeCloseTo(0, 0);
    expect(spot?.angle).toBeCloseTo(0, 5);
  });

  it("moves along the road past a bend", () => {
    const spot = placeOnRoad([street([0, 0], [300, 0]), street([300, 0], [300, 300])], 100);
    expect(spot?.angle).not.toBeNull();
    const [x, y] = spot?.position.map((degrees) => degrees / M) ?? [];
    expect(Math.min(Math.abs(x - 300), Math.abs(y))).toBeLessThan(1);
  });

  it("writes upright where no stretch has room", () => {
    const spot = placeOnRoad([street([0, 0], [60, 0])], 100);
    expect(spot?.angle).toBeNull();
    expect(spot?.position[0] / M).toBeCloseTo(30, 0);
    expect(placeOnRoad([], 100)).toBeNull();
  });
});
