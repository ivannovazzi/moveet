import { beforeEach, describe, expect, it } from "vitest";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";
import type { ClockState } from "@/types";
import { HeatClock } from "./heatClock";

const clockAt = (timeline: number, speedMultiplier: number): ClockState => ({
  currentTime: new Date(timeline).toISOString(),
  speedMultiplier,
  hour: 9,
  timeOfDay: "midday",
  timeline,
});

describe("HeatClock", () => {
  beforeEach(resetSimulatedTime);

  it("runs as fast as the simulation", () => {
    const clock = new HeatClock();
    anchorSimulatedTime(clockAt(0, 60), true);
    expect(clock.read(1000, undefined)).toBe(0);
    expect(clock.read(1100, undefined)).toBeCloseTo(6000);
    anchorSimulatedTime(clockAt(0, 10), true);
    expect(clock.read(1200, undefined)).toBeCloseTo(1000);
  });

  it("stands still while the simulation does", () => {
    const clock = new HeatClock();
    anchorSimulatedTime(clockAt(0, 60), false);
    clock.read(1000, undefined);
    expect(clock.read(9000, undefined)).toBe(0);
  });

  it("goes on at once after a reset set the time back", () => {
    const clock = new HeatClock();
    anchorSimulatedTime(clockAt(3_600_000, 1), true);
    clock.read(1000, undefined);
    anchorSimulatedTime(clockAt(0, 1), true);
    clock.reset();
    expect(clock.read(2000, undefined)).toBe(0);
    expect(clock.read(2500, undefined)).toBeCloseTo(500);
  });

  it("goes by the recording in a replay", () => {
    const clock = new HeatClock();
    anchorSimulatedTime(clockAt(0, 60), false);
    clock.read(1000, { mode: "replay", speed: 4 });
    expect(clock.read(1100, { mode: "replay", speed: 4 })).toBeCloseTo(400);
    expect(clock.read(1200, { mode: "replay", speed: 4, paused: true })).toBe(0);
  });
});
