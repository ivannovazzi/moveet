import { describe, expect, it } from "vitest";
import type { SignalDTO } from "@moveet/shared-types";
import type { RoadNetwork } from "@/types";
import {
  applyUpdates,
  headAngle,
  headColor,
  headPosition,
  signalHeads,
  signalJunctions,
  type SignalHead,
} from "./signalHeads";

const approach = (edgeId: string, phase: number, roadWidthMeters = 16) => ({
  edgeId,
  phase,
  queue: 0,
  maxQueue: 0,
  roadWidthMeters,
});
const SIGNAL: SignalDTO = {
  id: "s1",
  position: [-1.3, 36.8],
  state: "GR",
  cycleSeconds: 60,
  offsetSeconds: 0,
  phases: [],
  // From the south going north, and from the west going east.
  approaches: [approach("-1.301,36.8--1.3,36.8", 0), approach("-1.3,36.799--1.3,36.8", 1)],
};

const M = 111_320;
/** Around the junction, metres east and north, as `[lng, lat]`. */
const at = (east: number, north: number): [number, number] => [
  Number((36.8 + east / (M * Math.cos((1.3 * Math.PI) / 180))).toFixed(7)),
  Number((-1.3 + north / M).toFixed(7)),
];
const edge = (from: [number, number], to: [number, number]) =>
  `${from[1]},${from[0]}-${to[1]},${to[0]}`;
/** Roads of a width, each a line through points in metres. */
const roads = (...lines: [width: number, ...points: [number, number][]][]) =>
  ({
    type: "FeatureCollection",
    features: lines.map(([width, ...points]) => ({
      type: "Feature",
      properties: { highway: "residential", width: String(width) },
      geometry: { type: "LineString", coordinates: points.map(([x, y]) => at(x, y)) },
    })),
  }) as unknown as RoadNetwork;
const NOTHING = roads();
/** The head of an approach from the south, in metres from the junction. */
function fromSouth(network: RoadNetwork, stop: [number, number] = [0, 0], width = 8) {
  const id = edge(at(stop[0], stop[1] - 60), at(...stop));
  const signal = { ...SIGNAL, approaches: [approach(id, 0, width)] };
  const heads = signalHeads([signal], "right", network);
  const [lng, lat] = headPosition(heads[0]);
  const [junction] = signalJunctions([signal], heads, network);
  return {
    east: (lng - 36.8) * M * Math.cos((1.3 * Math.PI) / 180),
    north: (lat + 1.3) * M,
    junction,
  };
}

describe("where a head stands", () => {
  it("is before the road that crosses, where the first vehicle waits", () => {
    const { east, north } = fromSouth(
      roads([8, [0, -60], [0, 0], [0, 60]], [10, [-60, 0], [0, 0], [60, 0]])
    );
    expect(north).toBeCloseTo(-6, 1);
    expect(east).toBeCloseTo(5.2, 1);
  });

  it("is the same at a T junction, on the side with a road and on the one without", () => {
    for (const end of [60, -60]) {
      const network = roads([8, [0, -60], [0, 0], [0, 60]], [6, [0, 0], [end, 0]]);
      expect(fromSouth(network).north).toBeCloseTo(-4, 1);
    }
  });

  it("is at the node if that is a stop line or a crossing, and its marker at the junction", () => {
    const network = roads(
      [8, [0, -80], [0, -20], [0, 0], [0, 60]],
      [10, [-60, 0], [0, 0], [60, 0]]
    );
    const { north, junction } = fromSouth(network, [0, -20]);
    expect(north).toBeCloseTo(-20, 1);
    expect(junction[1]).toBeCloseTo(-1.3, 6);

    const crossing = roads([8, [0, -80], [0, -20], [0, 60]]);
    expect(fromSouth(crossing, [0, -20]).north).toBeCloseTo(-20, 1);
  });

  it("is outside the ring of a roundabout", () => {
    const ring = Array.from({ length: 25 }, (_, i): [number, number] => {
      const angle = (i / 24) * 2 * Math.PI - Math.PI / 2;
      return [Math.cos(angle) * 20, 20 + Math.sin(angle) * 20];
    });
    const { east, north } = fromSouth(roads([8, [0, -60], [0, 0]], [8, ...ring]));
    expect(Math.hypot(east, north - 20)).toBeGreaterThan(24);
    expect(north).toBeGreaterThan(-10);
  });

  it("is not on a road that joins at an angle or runs alongside", () => {
    const { east, north } = fromSouth(
      roads([8, [0, -60], [0, 0], [0, 60]], [8, [0, 0], [30, -40]])
    );
    // Its distance from the middle of the road that joins.
    expect(Math.abs(east * 0.8 + north * 0.6)).toBeGreaterThan(4);

    const beside = fromSouth(roads([8, [0, -60], [0, 60]], [6, [9, -60], [9, 60]]));
    expect(Math.abs(beside.east - 9)).toBeGreaterThan(3);
    expect(Math.abs(beside.east)).toBeGreaterThan(4);
  });
});

describe("signalHeads", () => {
  it("reads the stop line and the direction of travel off the edge", () => {
    const [north, east] = signalHeads([SIGNAL], "right", NOTHING);
    expect(north.stopLine).toEqual([36.8, -1.3]);
    expect(headAngle(north)).toBeCloseTo(0, 5);
    expect(headAngle(east)).toBeCloseTo(-90, 5);
  });

  it("tells the separator from a minus sign, on either side of the equator", () => {
    const read = (edgeId: string) => {
      const [head] = signalHeads(
        [{ ...SIGNAL, approaches: [approach(edgeId, 0)] }],
        "right",
        NOTHING
      );
      return [head.stopLine, Math.round(headAngle(head))];
    };
    expect(read("-1.28,36.80--1.27,36.80")).toEqual([[36.8, -1.27], 0]);
    expect(read("51.50,-0.12-51.51,-0.12")).toEqual([[-0.12, 51.51], 0]);
    expect(read("51.50,0.12-51.50,-0.12")).toEqual([[-0.12, 51.5], 90]);
  });

  it("skips an approach it cannot place", () => {
    const odd = { ...SIGNAL, approaches: [approach("n1", 0), approach("1,2-1,2", 0)] };
    expect(signalHeads([odd], "right", NOTHING)).toEqual([]);
  });

  it.each([
    ["right", 1],
    ["left", -1],
  ] as const)(
    "stands beside the road where traffic keeps %s, wide or narrow",
    (driveSide, side) => {
      for (const width of [5, 16, 24]) {
        const approaches = SIGNAL.approaches.map((a) => ({ ...a, roadWidthMeters: width }));
        const heads = signalHeads([{ ...SIGNAL, approaches }], driveSide, NOTHING);
        const [north, east] = heads.map((head) => headPosition(head));
        for (const aside of [(north[0] - 36.8) * side, (-1.3 - east[1]) * side]) {
          expect(aside * 111_320).toBeGreaterThan(width / 2);
          expect(aside * 111_320).toBeLessThan(width / 2 + 2);
        }
      }
    }
  );
});

describe("signal states", () => {
  const [first, second] = signalHeads([SIGNAL], "right", NOTHING) as [SignalHead, SignalHead];

  it("shows each approach the letter of its own phase", () => {
    const states = new Map([["s1", "GR"]]);
    expect(headColor(first, states)).toBe("green");
    expect(headColor(second, states)).toBe("red");
    expect(headColor(first, new Map([["s1", "YR"]]))).toBe("amber");
  });

  it("applies changes, and keeps the same map when there are none", () => {
    const states = new Map([["s1", "GR"]]);
    expect(applyUpdates(states, [["s1", "GR"]])).toBe(states);
    expect(applyUpdates(states, [["unknown", "RG"]])).toBe(states);
    expect(applyUpdates(states, [["s1", "YR"]]).get("s1")).toBe("YR");
    expect(states.get("s1")).toBe("GR");
  });
});
