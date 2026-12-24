import { afterEach, describe, expect, it } from "vitest";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";
import { formatArrivalTime, formatClock, formatDuration, formatExactDuration } from "./duration";

describe("formatDuration", () => {
  it("uses seconds under a minute", () => {
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(0.4)).toBe("0 s");
  });

  it("uses whole minutes under an hour", () => {
    expect(formatDuration(60)).toBe("1 min");
    expect(formatDuration(12 * 60 + 20)).toBe("12 min");
  });

  it("splits hours and minutes above an hour", () => {
    expect(formatDuration(3600)).toBe("1 h");
    expect(formatDuration(3600 + 5 * 60)).toBe("1 h 5 min");
  });

  it("renders a gap, not a zero, for a missing or nonsensical value", () => {
    // The simulator omits the ETA entirely for an unrouted vehicle; "0 s" there
    // would read as "arriving now".
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(0)).toBe("—");
    expect(formatDuration(-5)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("—");
  });

  it("takes a caller-supplied empty rendering", () => {
    expect(formatDuration(undefined, "")).toBe("");
    expect(formatDuration(undefined, "none")).toBe("none");
  });
});

describe("formatExactDuration", () => {
  it("keeps the seconds somebody set, and drops the ones that are zero", () => {
    expect(formatExactDuration(0)).toBe("0 s");
    expect(formatExactDuration(45)).toBe("45 s");
    expect(formatExactDuration(90)).toBe("1 min 30 s");
    // "120m 0s" is what a two-hour scenario used to say.
    expect(formatExactDuration(120)).toBe("2 min");
    expect(formatExactDuration(7200)).toBe("2 h");
    expect(formatExactDuration(3900)).toBe("1 h 5 min");
  });
});

describe("formatClock", () => {
  it("pads what follows the first figure, and nothing before it", () => {
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(346)).toBe("5:46");
    expect(formatClock(3725)).toBe("1:02:05");
  });

  it("never runs below zero", () => {
    expect(formatClock(-3)).toBe("0:00");
    expect(formatClock(Number.NaN)).toBe("0:00");
  });
});

describe("formatArrivalTime", () => {
  afterEach(() => resetSimulatedTime());

  it("counts from the simulated clock, not from the computer's", () => {
    const seven = new Date(2024, 0, 1, 7, 0, 0);
    anchorSimulatedTime(
      {
        currentTime: seven.toISOString(),
        speedMultiplier: 1,
        hour: 7,
        timeOfDay: "morning_rush",
        timeline: 50_000,
      },
      false
    );
    expect(formatArrivalTime(1800)).toBe("07:30");
  });

  const now = new Date("2026-09-17T09:00:00Z").getTime();

  it("adds the ETA to the current time", () => {
    const expected = new Date(now + 1800 * 1000).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    expect(formatArrivalTime(1800, now)).toBe(expected);
  });

  it("renders zero seconds as the current time rather than a gap", () => {
    const expected = new Date(now).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    expect(formatArrivalTime(0, now)).toBe(expected);
  });

  it("renders a gap for a missing or nonsensical ETA", () => {
    expect(formatArrivalTime(undefined, now)).toBe("—");
    expect(formatArrivalTime(null, now)).toBe("—");
    expect(formatArrivalTime(-1, now)).toBe("—");
    expect(formatArrivalTime(Number.NaN, now)).toBe("—");
  });
});
