import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";
import type { ClockState } from "@/types";
import { useClock } from "./useClock";

vi.mock("@/utils/client", () => ({
  default: {
    getClock: vi.fn().mockResolvedValue({}),
    setClock: vi.fn().mockResolvedValue({}),
    onClock: vi.fn(),
    offClock: vi.fn(),
  },
}));

const SEVEN: ClockState = {
  currentTime: new Date(2024, 0, 1, 7, 0, 0).toISOString(),
  speedMultiplier: 10,
  hour: 7,
  timeOfDay: "morning_rush",
  timeline: 50_000,
};

describe("useClock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetSimulatedTime();
    vi.useRealTimers();
  });

  const time = (clock: ClockState) => new Date(clock.currentTime).toLocaleTimeString("en-GB");

  it("shows the simulated time between two frames, at the speed it runs at", () => {
    anchorSimulatedTime({ ...SEVEN, achievedMultiplier: 6 }, true);
    const { result } = renderHook(() => useClock());
    act(() => void vi.advanceTimersByTime(10_000));
    expect(time(result.current.clock)).toBe("07:01:00");
  });

  it("stands still while the simulation is stopped", () => {
    anchorSimulatedTime(SEVEN, false);
    const { result } = renderHook(() => useClock());
    act(() => void vi.advanceTimersByTime(60_000));
    expect(time(result.current.clock)).toBe("07:00:00");
  });
});
