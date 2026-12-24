import { describe, expect, it } from "vitest";
import type { SignalDTO } from "@moveet/shared-types";
import {
  applyUpdates,
  headAngle,
  headColor,
  headPosition,
  signalHeads,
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

describe("signalHeads", () => {
  it("reads the stop line and the direction of travel off the edge", () => {
    const [north, east] = signalHeads([SIGNAL], "right");
    expect(north.stopLine).toEqual([36.8, -1.3]);
    expect(headAngle(north)).toBeCloseTo(0, 5);
    expect(headAngle(east)).toBeCloseTo(-90, 5);
  });

  it("tells the separator from a minus sign, on either side of the equator", () => {
    const at = (edgeId: string) => {
      const [head] = signalHeads([{ ...SIGNAL, approaches: [approach(edgeId, 0)] }], "right");
      return [head.stopLine, Math.round(headAngle(head))];
    };
    expect(at("-1.28,36.80--1.27,36.80")).toEqual([[36.8, -1.27], 0]);
    expect(at("51.50,-0.12-51.51,-0.12")).toEqual([[-0.12, 51.51], 0]);
    expect(at("51.50,0.12-51.50,-0.12")).toEqual([[-0.12, 51.5], 90]);
  });

  it("skips an approach it cannot place", () => {
    const odd = { ...SIGNAL, approaches: [approach("n1", 0), approach("1,2-1,2", 0)] };
    expect(signalHeads([odd], "right")).toEqual([]);
  });

  it("stands each head before its stop line, clear of the others", () => {
    const [north, east] = signalHeads([SIGNAL], "right").map((head) => headPosition(head, 1));
    expect(north[1]).toBeLessThan(-1.3);
    expect(east[0]).toBeLessThan(36.8);
    const apart = Math.hypot(north[0] - east[0], north[1] - east[1]) * 111_320;
    expect(apart).toBeGreaterThan(15);
  });

  it.each([
    ["right", 1],
    ["left", -1],
  ] as const)(
    "stands beside the road where traffic keeps %s, wide or narrow",
    (driveSide, side) => {
      for (const width of [5, 16, 24]) {
        const approaches = SIGNAL.approaches.map((a) => ({ ...a, roadWidthMeters: width }));
        const heads = signalHeads([{ ...SIGNAL, approaches }], driveSide);
        const [north, east] = heads.map((head) => headPosition(head, 0.1));
        for (const aside of [(north[0] - 36.8) * side, (-1.3 - east[1]) * side]) {
          expect(aside * 111_320).toBeGreaterThan(width / 2);
          expect(aside * 111_320).toBeLessThan(width / 2 + 2);
        }
      }
    }
  );

  it("keeps that distance in pixels when seen from further out", () => {
    const [head] = signalHeads([SIGNAL], "right");
    const gap = (metersPerPixel: number) =>
      ((-1.3 - headPosition(head, metersPerPixel)[1]) * 111_320) / metersPerPixel;
    expect(gap(4)).toBeCloseTo(gap(8), 3);
  });
});

describe("signal states", () => {
  const [first, second] = signalHeads([SIGNAL], "right") as [SignalHead, SignalHead];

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
