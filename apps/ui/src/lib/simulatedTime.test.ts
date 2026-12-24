import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  anchorSimulatedTime,
  formatSimulatedTime,
  onSimulatedTimeAnchor,
  realDelay,
  resetSimulatedTime,
  simulatedNow,
  toCalendar,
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

  describe("the calendar", () => {
    const at = (iso: string) => Date.parse(iso);

    it("reads a timestamp on the clock of the simulated world", () => {
      anchorSimulatedTime(clock(), true);
      expect(toCalendar(50_000)).toBe(at("2024-01-01T07:00:00Z"));
      expect(toCalendar(50_000 - 60_000)).toBe(at("2024-01-01T06:59:00Z"));
    });

    it("leaves timestamps alone before the first reading", () => {
      expect(toCalendar(123)).toBe(123);
    });

    it("keeps the time an event had when the calendar is moved later", () => {
      anchorSimulatedTime(clock(), true);
      anchorSimulatedTime(
        clock({ timeline: 80_000, currentTime: "2024-01-01T17:00:00.000Z" }),
        true
      );
      expect(toCalendar(60_000)).toBe(at("2024-01-01T07:00:10Z"));
      expect(toCalendar(80_000)).toBe(at("2024-01-01T17:00:00Z"));
    });

    it("starts over when the simulator restarts on an earlier timeline", () => {
      anchorSimulatedTime(clock({ timeline: 900_000 }), true);
      anchorSimulatedTime(clock({ currentTime: "2024-01-01T09:00:00.000Z" }), true);
      expect(toCalendar(50_000)).toBe(at("2024-01-01T09:00:00Z"));
    });

    it("formats as a 24 hour clock, with seconds on request", () => {
      const local = new Date(2024, 0, 1, 17, 5, 9);
      anchorSimulatedTime(clock({ currentTime: local.toISOString() }), true);
      expect(formatSimulatedTime(50_000)).toBe("17:05");
      expect(formatSimulatedTime(50_000, { seconds: true })).toBe("17:05:09");
      expect(formatSimulatedTime(Number.NaN)).toBe("—");
    });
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
