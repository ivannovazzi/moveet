import { describe, it, expect } from "vitest";
import { gradeReport, toJUnit, toMarkdown, toText } from "../headless/reporters";
import type { ScenarioRunReport } from "../headless/ScenarioRunner";

function runReport(overrides: Partial<ScenarioRunReport> = {}): ScenarioRunReport {
  return {
    scenario: { name: "night <shift>", duration: 60, eventCount: 2, assertionCount: 1 },
    seed: 7,
    stepMs: 1000,
    steps: 60,
    simSeconds: 60,
    eventsExecuted: 2,
    completed: true,
    eventErrors: [],
    metrics: {
      simSeconds: 60,
      jobs: {
        total: 1,
        complete: 1,
        failed: 0,
        cancelled: 0,
        unfinished: 0,
        slaBreached: 0,
        etaToPickupSeconds: [30],
        etaToDropoffSeconds: [60],
        errors: [],
      },
      vehicles: { count: 3, avgSpeedKph: 20, totalDistanceKm: 1, maxIdleSecondsById: {} },
    },
    assertions: [
      { type: "job_failures", label: "failed jobs <= 0", passed: true, expected: "0", actual: "0" },
    ],
    passed: true,
    wallMs: 1500,
    ...overrides,
  };
}

const failing = runReport({
  passed: false,
  assertions: [
    {
      type: "fleet_avg_speed",
      label: 'speed "a|b" & more',
      passed: false,
      expected: ">= 5 km/h",
      actual: "1 km/h",
      detail: "line one\nline two \u0007",
    },
  ],
  eventErrors: [{ at: 5, action: "dispatch", error: "no such <vehicle>" }],
});

const empty = runReport({ assertions: [] });

describe("gradeReport", () => {
  it("grades a run that checked something as passed or failed", () => {
    expect(gradeReport(runReport(), { map: "m" })).toMatchObject({
      verdict: "passed",
      passed: true,
    });
    expect(gradeReport(failing, { map: "m" })).toMatchObject({ verdict: "failed", passed: false });
  });

  it("does not call a run without assertions a pass", () => {
    expect(gradeReport(empty, { map: "m" }).verdict).toBe("ungraded");
  });

  it("fails a run without assertions when they are required", () => {
    const report = gradeReport(empty, { map: "m", requireAssertions: true });
    expect(report).toMatchObject({ verdict: "failed", passed: false });
    expect(report.failures[0]).toContain("nothing was graded");
  });

  it("fails an ungraded run whose timeline threw", () => {
    const threw = runReport({ assertions: [], passed: false, eventErrors: failing.eventErrors });
    expect(gradeReport(threw, { map: "m" }).verdict).toBe("failed");
  });

  it("fails a run that lost telemetry", () => {
    const telemetry = { url: "http://a", pushes: 9, failedPushes: 2, samples: 7, lastError: "502" };
    const report = gradeReport(runReport(), { map: "m", telemetry });
    expect(report.verdict).toBe("failed");
    expect(report.failures).toEqual(["2 of 9 telemetry pushes failed: 502"]);
  });
});

describe("toText", () => {
  it("never prints PASSED for an ungraded run", () => {
    const text = toText(gradeReport(empty, { map: "m" }));
    expect(text).toContain("nothing was graded");
    expect(text).not.toContain("PASSED");
  });
});

describe("toJUnit", () => {
  it("reports one case per assertion, with run metadata", () => {
    const junit = toJUnit(gradeReport(runReport(), { map: "demo" }));
    expect(junit).toContain('<testsuite name="night &lt;shift&gt;" tests="1" failures="0"');
    expect(junit).toContain('time="1.500"');
    expect(junit).toContain('<property name="seed" value="7"/>');
    expect(junit).toContain(
      '<testcase classname="night &lt;shift&gt;" name="failed jobs &lt;= 0"/>'
    );
  });

  it("separates failed assertions from actions that threw, and escapes both", () => {
    const junit = toJUnit(gradeReport(failing, { map: "demo" }));
    expect(junit).toContain('tests="2" failures="1" errors="1" skipped="0"');
    expect(junit).toContain('name="speed &quot;a|b&quot; &amp; more"');
    expect(junit).toContain("(line one&#10;line two )");
    expect(junit).toContain('<error message="no such &lt;vehicle&gt;"/>');
  });

  it("marks an ungraded run skipped, and a required one failed", () => {
    const skipped = toJUnit(gradeReport(empty, { map: "demo" }));
    expect(skipped).toContain('tests="1" failures="0" errors="0" skipped="1"');
    expect(skipped).toContain("nothing was graded");
    const required = toJUnit(gradeReport(empty, { map: "demo", requireAssertions: true }));
    expect(required).toContain('tests="1" failures="1" errors="0" skipped="0"');
  });
});

describe("toMarkdown", () => {
  it("tabulates the assertions without letting their text break the table", () => {
    const markdown = toMarkdown(gradeReport(failing, { map: "demo" }));
    expect(markdown).toContain("## night &lt;shift>: FAILED (1/1 assertions, 1 action errors)");
    expect(markdown).toContain('| **FAIL** | speed "a\\|b" &amp; more | >= 5 km/h |');
    expect(markdown).toContain("- **FAIL** dispatch at 5s threw: no such &lt;vehicle>");
  });

  it("says loudly that nothing was graded", () => {
    const markdown = toMarkdown(gradeReport(empty, { map: "demo" }));
    expect(markdown).toContain("NOT GRADED");
    expect(markdown).not.toContain("PASSED");
  });
});
