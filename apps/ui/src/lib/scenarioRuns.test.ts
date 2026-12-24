import { describe, expect, it } from "vitest";
import { explainVerdict, formatClock, humanize, slugify } from "./scenarioRuns";
import type { ScenarioAssertionState, ScenarioRunResult } from "@/types";

const run = (
  states: ScenarioAssertionState[],
  patch: Partial<ScenarioRunResult> = {}
): ScenarioRunResult => ({
  runId: "r",
  outcome: "completed",
  verdict: "passed",
  assertions: states.map((state) => ({ type: "t", label: "l", state, expected: "e", actual: "a" })),
  eventErrors: [],
  routing: { failed: 0 },
  ...patch,
});

describe("explainVerdict", () => {
  it("says a run without assertions is not graded", () => {
    expect(explainVerdict(run([], { verdict: "not_graded" }))).toContain("not graded");
  });

  it("says a stopped run is not graded", () => {
    expect(explainVerdict(run(["skipped"], { outcome: "stopped", verdict: "not_graded" }))).toBe(
      "Stopped before the end, so it was not graded."
    );
  });

  it("counts what held and what failed to run", () => {
    expect(explainVerdict(run(["passed", "failed"], { verdict: "failed" }))).toBe(
      "1 of 2 assertions held."
    );
    expect(
      explainVerdict(
        run(["passed"], {
          verdict: "failed",
          eventErrors: [{ at: 1, action: "dispatch", error: "x" }],
        })
      )
    ).toBe("1 of 1 assertion held, and 1 event failed to run.");
  });

  it("says when route searches failed", () => {
    const routing = { failed: 2, lastError: "worker crashed" };
    expect(explainVerdict(run(["passed"], { verdict: "failed", routing }))).toBe(
      "1 of 1 assertion held, and 2 route searches failed."
    );
    const eventErrors = [{ at: 1, action: "dispatch", error: "x" }];
    expect(explainVerdict(run(["passed"], { verdict: "failed", eventErrors, routing }))).toBe(
      "1 of 1 assertion held, 1 event failed to run and 2 route searches failed."
    );
  });

  it("does not claim a result while the run is going", () => {
    expect(explainVerdict(run(["pending"], { outcome: "running", verdict: "pending" }))).toContain(
      "judged when the run ends"
    );
  });
});

describe("slugify", () => {
  it("makes a plain file name", () => {
    expect(slugify("Rush hour: north & south!")).toBe("rush-hour-north-south");
    expect(slugify("../..")).toBe("scenario");
    expect(slugify("moveet-2026-05-25T08-00-00.000Z-3v")).toBe(
      "moveet-2026-05-25t08-00-00-000z-3v"
    );
  });
});

describe("formatClock", () => {
  it("formats timeline positions", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});

describe("humanize", () => {
  it("reads snake and camel case", () => {
    expect(humanize("set_traffic_profile")).toBe("Set traffic profile");
    expect(humanize("atLeastKph")).toBe("At least kph");
  });
});
