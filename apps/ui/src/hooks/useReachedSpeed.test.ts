import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ClockState } from "@/types";
import { useReachedSpeed } from "./useReachedSpeed";

const at = (speedMultiplier: number, achievedMultiplier?: number): ClockState => ({
  currentTime: "2026-01-05T07:00:00.000Z",
  speedMultiplier,
  hour: 7,
  timeOfDay: "morning_rush",
  achievedMultiplier,
});

describe("useReachedSpeed", () => {
  const follow = (first: ClockState, running = true) =>
    renderHook(({ clock, on }) => useReachedSpeed(clock, on), {
      initialProps: { clock: first, on: running },
    });

  it("says nothing while the simulator keeps up, or has not told", () => {
    expect(follow(at(60, 60)).result.current).toBeNull();
    expect(follow(at(60, 57)).result.current).toBeNull();
    expect(follow(at(3600)).result.current).toBeNull();
  });

  it("gives the speed reached when it falls behind, and nothing once stopped", () => {
    const { result, rerender } = follow(at(3600, 87.4));
    expect(result.current).toBe(87.4);
    rerender({ clock: at(3600, 87.4), on: false });
    expect(result.current).toBeNull();
  });

  it("does not come and go around the limit", () => {
    const { result, rerender } = follow(at(100, 89));
    const reach = (speed: number) => {
      rerender({ clock: at(100, speed), on: true });
      return result.current;
    };
    expect(result.current).toBe(89);
    expect(reach(92)).toBe(92);
    expect(reach(96)).toBeNull();
    expect(reach(92)).toBeNull();
    expect(reach(89)).toBe(89);
  });
});
