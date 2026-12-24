import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";
import { analyticsStore, type AnalyticsSnapshot } from "./analyticsStore";

const CLOCK = {
  currentTime: "2024-01-01T07:00:00.000Z",
  speedMultiplier: 10,
  hour: 7,
  timeOfDay: "morning_rush",
  timeline: 50_000,
} as const;

function snapshot(activeVehicles: number): AnalyticsSnapshot {
  return {
    summary: { activeVehicles, timestamp: Date.now() },
    fleets: [{ fleetId: "f", activeCount: activeVehicles }],
  } as unknown as AnalyticsSnapshot;
}

describe("analyticsStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    analyticsStore.clear();
  });

  afterEach(() => {
    analyticsStore.clear();
    resetSimulatedTime();
    vi.useRealTimers();
  });

  it("puts samples on the simulated timeline", () => {
    anchorSimulatedTime(CLOCK, true);
    analyticsStore.push(snapshot(1));
    vi.advanceTimersByTime(5_000);
    analyticsStore.push(snapshot(2));
    expect(analyticsStore.getSummaryHistory().map((s) => s.timestamp)).toEqual([50_000, 100_000]);
  });

  it("replaces the last sample while no simulated time passes", () => {
    anchorSimulatedTime(CLOCK, false);
    analyticsStore.push(snapshot(1));
    vi.advanceTimersByTime(5_000);
    analyticsStore.push(snapshot(2));
    expect(analyticsStore.getSummaryHistory().map((s) => s.activeVehicles)).toEqual([2]);
    expect(analyticsStore.getFleetHistory("f")).toHaveLength(1);
    expect(analyticsStore.getSummary()?.activeVehicles).toBe(2);
  });
});
