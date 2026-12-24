import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  anchorSimulatedTime,
  onSimulatedTimeAnchor,
  realDelay,
  resetSimulatedTime,
  simulatedNow,
} from "./simulatedTime";
import type { ClockState } from "@/types";

function clock(overrides: Partial<ClockState> = {}): ClockState {
  return {
    currentTime: "2024-01-01T07:00:00.000Z",
    speedMultiplier: 1,
    hour: 7,
    timeOfDay: "morning_rush",
    timeline: 50_000,
    ...overrides,
  };
}

describe("simulatedTime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });

  afterEach(() => {
    resetSimulatedTime();
    vi.useRealTimers();
  });

  it("is the wall clock until the simulator publishes its timeline", () => {
    expect(simulatedNow()).toBe(1_000_000);
    anchorSimulatedTime(clock({ timeline: undefined }), true);
    expect(simulatedNow()).toBe(1_000_000);
    expect(realDelay(500)).toBe(500);
  });

  it("runs at the speed multiplier from the last reading", () => {
    anchorSimulatedTime(clock({ speedMultiplier: 10 }), true);
    vi.advanceTimersByTime(1_000);
    expect(simulatedNow()).toBe(60_000);
    expect(realDelay(5_000)).toBe(500);
  });

  it("runs at the speed the simulator reaches when that is lower", () => {
    anchorSimulatedTime(clock({ speedMultiplier: 10, achievedMultiplier: 4 }), true);
    vi.advanceTimersByTime(1_000);
    expect(simulatedNow()).toBe(54_000);
  });

  it("stands still while the simulation is stopped", () => {
    anchorSimulatedTime(clock(), false);
    vi.advanceTimersByTime(60_000);
    expect(simulatedNow()).toBe(50_000);
    expect(realDelay(1)).toBe(Number.POSITIVE_INFINITY);
  });

  it("tells subscribers about a new reading until they unsubscribe", () => {
    const listener = vi.fn();
    const off = onSimulatedTimeAnchor(listener);
    anchorSimulatedTime(clock(), true);
    off();
    anchorSimulatedTime(clock(), true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
