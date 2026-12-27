import { describe, expect, it } from "vitest";
import type { RoadNetwork } from "@/types";
import { packRoads } from "./nameSource";
import { curveAt, NamePlacer, nameSizePx, toWorld, type PlacedName } from "./placement";

type Feature = RoadNetwork["features"][number];
type Metres = [number, number];

/** Close to the equator a degree is about 111 km both ways. */
const M = 1 / 111_320;
const EVERYWHERE = { west: -1, south: -1, east: 1, north: 1 };

function road(name: string | undefined, metres: Metres[], highway = "residential") {
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates: metres.map(([x, y]) => [x * M, y * M]) },
    properties: { name, highway },
  } as unknown as Feature;
}

const placer = (features: Feature[], lights: Metres[] = [], markers = lights) =>
  new NamePlacer(
    packRoads({ type: "FeatureCollection", features } as RoadNetwork, {
      lights: lights.map(([x, y]) => [x * M, y * M]),
      markers: markers.map(([x, y]) => [x * M, y * M]),
    })
  );
const names = (features: Feature[], zoom = 17) => placer(features).within(EVERYWHERE, zoom);
const at = ({ position: [lng, lat] }: PlacedName): Metres => [lng / M, lat / M];
const ids = (placed: PlacedName[]) => placed.map(({ id }) => id).sort();

/** A block of streets with a long avenue through it. */
const DISTRICT = [
  road(
    "Grand Avenue",
    [
      [-3000, 0],
      [3000, 0],
    ],
    "primary"
  ),
  ...Array.from({ length: 12 }, (_, i) =>
    road(`Street Number ${i}`, [
      [-1500 + i * 250, -900],
      [-1500 + i * 250, 900],
    ])
  ),
];

describe("NamePlacer", () => {
  it("keeps every name where it is while the map is panned", () => {
    const source = placer(DISTRICT);
    const view = (x: number) => ({
      west: (x - 600) * M,
      east: (x + 600) * M,
      south: -400 * M,
      north: 400 * M,
    });
    let before = source.within(view(-1500), 17);
    for (let x = -1480; x <= 1500; x += 20) {
      const now = source.within(view(x), 17);
      const inView = ({ position: [lng] }: PlacedName) => Math.abs(lng / M - x) < 550;
      expect(ids(now.filter(inView))).toEqual(ids(before.filter(inView)));
      before = now;
    }
  });

  it("only adds names on the way in, and moves none", () => {
    const source = placer(DISTRICT);
    let before = ids(source.within(EVERYWHERE, 14));
    for (let zoom = 14.1; zoom <= 20; zoom += 0.1) {
      const now = ids(source.within(EVERYWHERE, zoom));
      expect(now).toEqual(expect.arrayContaining(before));
      before = now;
    }
    // Asked for the closest zoom first, the answer is the same.
    const other = placer(DISTRICT);
    other.within(EVERYWHERE, 20);
    expect(ids(other.within(EVERYWHERE, 16))).toEqual(ids(source.within(EVERYWHERE, 16)));
  });

  it("writes a name in the middle of its road, across the pieces it is mapped in", () => {
    const placed = names([
      road("Joined Street", [
        [0, 0],
        [70, 0],
      ]),
      road("Joined Street", [
        [140, 0],
        [70, 0],
      ]),
    ]);
    expect(placed).toHaveLength(1);
    expect(at(placed[0])[0]).toBeCloseTo(70, 0);
  });

  it("follows a bend, and leaves out a corner", () => {
    const radius = 150;
    const arc = Array.from({ length: 19 }, (_, i): Metres => {
      const angle = (i * 5 * Math.PI) / 180;
      return [radius * Math.cos(angle), radius * Math.sin(angle)];
    });
    const [name] = names([road("Curved Street", arc)]);
    const perMetre = toWorld(M, 0)[0] - toWorld(0, 0)[0];
    const [x, y] = at(name);
    for (let way = -0.9; way <= 0.9; way += 0.1) {
      const [dx, dy] = curveAt(name, way * name.reach).map((world) => world / perMetre);
      expect(Math.abs(Math.hypot(x + dx, y + dy) - radius)).toBeLessThan(0.5);
    }
    expect(
      names(
        [
          road("Corner Street", [
            [0, 0],
            [60, 0],
            [60, 60],
          ]),
        ],
        16
      )
    ).toHaveLength(0);
  });

  it("leaves out a road too short for its name, until it is seen from closer", () => {
    const short = [
      road("A Rather Long Name", [
        [0, 0],
        [60, 0],
      ]),
    ];
    expect(names(short, 16)).toHaveLength(0);
    expect(names(short, 19)).toHaveLength(1);
  });

  it("names main roads first, and lets no two names touch", () => {
    expect(new Set(names(DISTRICT, 14).map(({ text }) => text))).toEqual(new Set(["Grand Avenue"]));
    const pixel = 1 / 2 ** 17;
    const discs = names(DISTRICT, 17).map(({ position, text, scale, ...name }) => {
      const [x, y] = toWorld(...position);
      const half = (text.length * 0.56 * nameSizePx(17) * scale * pixel) / 2;
      return [-1, -0.5, 0, 0.5, 1].map((share) => {
        const [dx, dy] = curveAt({ position, text, scale, ...name }, share * half);
        return [x + dx, y + dy];
      });
    });
    discs.forEach((one, i) => {
      for (const other of discs.slice(i + 1)) {
        for (const [ax, ay] of one) {
          for (const [bx, by] of other) {
            expect(Math.hypot(ax - bx, ay - by)).toBeGreaterThan(nameSizePx(17) * pixel);
          }
        }
      }
    });
  });

  it("repeats a name along a long road, but not on its other carriageway", () => {
    const long = (y: number) =>
      road("Dual Highway", [
        [0, y],
        [2000, y],
      ]);
    const one = names([long(0)]);
    expect(one.length).toBeGreaterThan(2);
    expect(names([long(0), long(20)]).length).toBeLessThanOrEqual(one.length + 1);
    const spots = names([long(0), long(20)])
      .map((name) => at(name)[0])
      .sort((a, b) => a - b);
    for (let i = 1; i < spots.length; i++) expect(spots[i] - spots[i - 1]).toBeGreaterThan(200);
  });

  it("keeps clear of traffic lights", () => {
    const street = [
      road("Signal Street", [
        [0, 0],
        [400, 0],
      ]),
    ];
    const [free] = placer(street).within(EVERYWHERE, 16);
    const [moved] = placer(street, [at(free)]).within(EVERYWHERE, 16);
    expect(Math.abs(at(moved)[0] - at(free)[0])).toBeGreaterThan(50);
  });

  it("skips roads without a name", () => {
    expect(
      names([
        road(undefined, [
          [0, 0],
          [500, 0],
        ]),
        road("", [
          [0, 9],
          [500, 9],
        ]),
      ])
    ).toEqual([]);
  });
});
