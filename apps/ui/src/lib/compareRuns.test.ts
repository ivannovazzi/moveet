import { describe, expect, it } from "vitest";
import { compareAssertions, compareMetrics, differentSetups } from "./compareRuns";
import { run } from "@/test/scenarioRuns";
import type { ScenarioAssertionResult, ScenarioRunRecord } from "@/types";

const assertion = (
  label: string,
  state: ScenarioAssertionResult["state"],
  actual = "1"
): ScenarioAssertionResult => ({ type: "t", label, state, expected: "e", actual });

const makeRun = (patch: Partial<ScenarioRunRecord> = {}) => run("a", patch);

describe("compareMetrics", () => {
  const find = (label: string, a = makeRun(), b = makeRun()) =>
    compareMetrics(a, b).find((row) => row.label === label)!;

  it("shows both values with no difference for equal runs", () => {
    expect(find("Jobs completed")).toEqual({
      label: "Jobs completed",
      a: "2",
      b: "2",
      delta: null,
    });
    expect(compareMetrics(makeRun(), makeRun()).every((row) => row.delta === null)).toBe(true);
  });

  it("signs the difference from the first run to the second", () => {
    const base = makeRun();
    const slower = makeRun({
      metrics: {
        ...base.metrics,
        vehicles: {
          ...base.metrics.vehicles,
          avgSpeedKph: 17.5,
          maxIdleSecondsById: { a: 3, b: 40 },
        },
      },
    });
    expect(find("Average speed", base, slower)).toMatchObject({
      a: "20 km/h",
      b: "17.5 km/h",
      delta: "-2.5",
    });
    expect(find("Longest idle", base, slower)).toMatchObject({ b: "40 s", delta: "+31" });
  });

  it("puts what happened to the jobs first", () => {
    const labels = compareMetrics(makeRun(), makeRun()).map((row) => row.label);
    expect(labels.slice(0, 5)).toEqual([
      "Jobs completed",
      "Jobs failed",
      "Jobs unfinished",
      "Jobs late",
      "Jobs past SLA",
    ]);
    expect(labels.indexOf("Scenario time")).toBeGreaterThan(labels.indexOf("Driven empty"));
  });

  it("says which change is better, and only where there is a better", () => {
    const base = makeRun({ elapsedSeconds: 60 });
    const { jobs, vehicles } = base.metrics;
    const other = makeRun({
      elapsedSeconds: 90,
      metrics: {
        ...base.metrics,
        jobs: { ...jobs, complete: 1, failed: 1, etaToPickupSeconds: [5, 9] },
        vehicles: { ...vehicles, totalDistanceKm: 9 },
      },
    });
    expect(find("Jobs completed", base, other)).toMatchObject({ delta: "-1", verdict: "worse" });
    expect(find("Jobs failed", base, other)).toMatchObject({ delta: "+1", verdict: "worse" });
    expect(find("Pickup ETA, p95", base, other).verdict).toBe("better");
    // A longer way or a longer run is neither.
    expect(find("Distance", base, other)).toMatchObject({ delta: "+7.5" });
    expect(find("Distance", base, other).verdict).toBeUndefined();
    expect(find("Scenario time", base, other).verdict).toBeUndefined();
    expect(find("Jobs completed", base, base).verdict).toBeUndefined();
  });

  it("does not judge a measured change under one percent", () => {
    const withEta = (seconds: number) => {
      const base = makeRun();
      return makeRun({
        metrics: { ...base.metrics, jobs: { ...base.metrics.jobs, etaToPickupSeconds: [seconds] } },
      });
    };
    const row = find("Pickup ETA, p95", withEta(200), withEta(201));
    expect(row).toMatchObject({ delta: "+1" });
    expect(row.verdict).toBeUndefined();
    expect(find("Pickup ETA, p95", withEta(200), withEta(210)).verdict).toBe("worse");
  });

  it("takes the difference between the values it shows", () => {
    const row = find(
      "Scenario time",
      makeRun({ elapsedSeconds: 60.02 }),
      makeRun({ elapsedSeconds: 60.049 })
    );
    expect(row).toMatchObject({ a: "60 s", b: "60 s", delta: null });
  });

  it("does not invent a value for something that was not measured", () => {
    expect(find("Dropoff ETA, p95")).toMatchObject({ a: "none", b: "none", delta: null });
    const base = makeRun();
    const noJobs = makeRun({
      metrics: { ...base.metrics, jobs: { ...base.metrics.jobs, etaToPickupSeconds: [] } },
    });
    expect(find("Pickup ETA, p95", base, noJobs)).toMatchObject({
      a: "20 s",
      b: "none",
      delta: "n/a",
    });
  });
});

describe("compareAssertions", () => {
  const change = (a: ScenarioAssertionResult[], b: ScenarioAssertionResult[]) =>
    compareAssertions(makeRun({ assertions: a }), makeRun({ assertions: b })).map((row) => [
      row.label,
      row.change,
    ]);

  it("names what changed in each assertion", () => {
    expect(
      change(
        [
          assertion("kept", "passed"),
          assertion("broke", "passed"),
          assertion("mended", "failed"),
          assertion("moved", "failed", "1"),
          assertion("gone", "passed"),
          assertion("cut", "passed"),
        ],
        [
          assertion("kept", "passed"),
          assertion("broke", "failed"),
          assertion("mended", "passed"),
          assertion("moved", "failed", "2"),
          assertion("cut", "skipped"),
          assertion("new", "passed"),
        ]
      )
    ).toEqual([
      ["kept", "same"],
      ["broke", "broke"],
      ["mended", "fixed"],
      ["moved", "changed"],
      ["gone", "removed"],
      ["cut", "changed"],
      ["new", "added"],
    ]);
  });

  it("pairs repeated assertions in order", () => {
    expect(
      change(
        [assertion("x", "passed"), assertion("x", "failed")],
        [assertion("x", "passed"), assertion("x", "passed")]
      )
    ).toEqual([
      ["x", "same"],
      ["x", "fixed"],
    ]);
  });
});

describe("differentSetups", () => {
  it("lists what makes two runs hard to compare", () => {
    expect(differentSetups(makeRun(), makeRun())).toEqual([]);
    expect(
      differentSetups(
        makeRun(),
        makeRun({
          map: "other",
          seed: 4,
          outcome: "stopped",
          scenario: { name: "Day", duration: 60, eventCount: 2 },
        })
      )
    ).toEqual(["scenario", "map", "seed", "outcome"]);
  });

  it("names the choices made at the start", () => {
    const setup = { mode: "repeatable", strategy: "nearest", forced: false, vehicles: 0 } as const;
    const a = makeRun({ setup });
    expect(
      differentSetups(
        a,
        makeRun({ setup: { mode: "live", strategy: "insertion", forced: true, vehicles: 9 } })
      )
    ).toEqual(["kind of run", "dispatch strategy", "vehicles at start"]);
    // Asking for the default by name changes nothing.
    expect(differentSetups(a, makeRun({ setup: { ...setup, forced: true } }))).toEqual([]);
    // An older run does not say what it was started with.
    expect(differentSetups(a, makeRun())).toEqual([]);
  });
});
