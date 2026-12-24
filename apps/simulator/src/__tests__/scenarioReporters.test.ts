import { describe, it, expect } from "vitest";
import { gradeReport, toJUnit, toMarkdown, toText } from "../headless/reporters";
import type { ScenarioRunReport } from "../headless/ScenarioRunner";

function runReport(overrides: Partial<ScenarioRunReport> = {}): ScenarioRunReport {
  const report = {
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
    dispatch: { strategy: "nearest" },
    routing: {
      requested: 12,
      routed: 10,
      noRoute: 1,
      superseded: 1,
      failed: 0,
      unroutedVehicles: 0,
      unroutedVehicleIds: [],
    },
    assertions: [
      { type: "job_failures", label: "failed jobs <= 0", passed: true, expected: "0", actual: "0" },
    ],
    passed: true,
    ...overrides,
  };
  // As the runner does: readable, but left out of the JSON.
  return Object.defineProperty(report, "wallMs", {
    value: 1500,
    enumerable: false,
  }) as ScenarioRunReport;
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

/** Every assertion held, but the fleet could not be routed. */
const unrouted = runReport({
  passed: false,
  routing: {
    requested: 12,
    routed: 9,
    noRoute: 0,
    superseded: 0,
    failed: 3,
    lastError: "worker <1> exited",
    unroutedVehicles: 2,
    unroutedVehicleIds: ["v1", "v2"],
  },
});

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

  it("keeps the wall time readable but out of the JSON", () => {
    const report = gradeReport(runReport(), { map: "m" });
    expect(report.wallMs).toBe(1500);
    expect(JSON.stringify(report)).not.toContain("wallMs");
  });

  it("names failed route searches as the reason a run failed", () => {
    const report = gradeReport(unrouted, { map: "m" });
    expect(report.verdict).toBe("failed");
    expect(report.failures).toEqual(["3 of 12 route searches failed: worker <1> exited"]);
  });

  it("passes on the runner's warning about a fleet without routes", () => {
    const { routing } = runReport();
    const warned = runReport({ routing: { ...routing, warning: "2 of 4 vehicles had no route" } });
    const report = gradeReport(warned, { map: "demo" });
    expect(report.passed).toBe(true);
    expect(toText(report)).toContain("WARNING: 2 of 4 vehicles had no route");
    expect(toMarkdown(report)).toContain("| Warning | 2 of 4 vehicles had no route |");
    expect(toText(gradeReport(runReport(), { map: "demo" }))).not.toContain("WARNING");
  });

  it("fails a run that lost telemetry", () => {
    const telemetry = { url: "http://a", pushes: 9, failedPushes: 2, samples: 7, lastError: "502" };
    const report = gradeReport(runReport(), { map: "m", telemetry });
    expect(report.verdict).toBe("failed");
    expect(report.failures).toEqual(["2 of 9 telemetry pushes failed: 502"]);
  });
});

describe("a run that fails only on routing", () => {
  const report = gradeReport(unrouted, { map: "demo" });
  const headline = "FAILED (0/1 assertions, 0 action errors, 3 failed route searches)";

  it("says so in the text summary", () => {
    const text = toText(report);
    expect(text).toContain("FAIL 3 of 12 route searches failed: worker <1> exited");
    expect(text).toContain(headline);
  });

  it("says so in JUnit", () => {
    const junit = toJUnit(report);
    expect(junit).toContain('tests="2" failures="1" errors="0" skipped="0"');
    expect(junit).toContain(
      '<failure message="3 of 12 route searches failed: worker &lt;1&gt; exited"/>'
    );
  });

  it("says so in the Markdown step summary", () => {
    const markdown = toMarkdown(report);
    expect(markdown).toContain(headline);
    expect(markdown).toContain("- **FAIL** 3 of 12 route searches failed: worker &lt;1> exited");
  });
});

describe("toText", () => {
  it("summarises the routing and the wall time", () => {
    const text = toText(gradeReport(runReport(), { map: "m" }));
    expect(text).toContain("60s simulated in 1500ms wall");
    expect(text).toContain(
      "Routing: 12 requested, 10 routed, 1 without a route, 1 superseded, 0 failed"
    );
    expect(text).not.toContain("still unrouted");
    expect(toText(gradeReport(unrouted, { map: "m" }))).toContain(
      "2 vehicles still unrouted at the end (v1, v2)"
    );
  });

  it("never prints PASSED for an ungraded run", () => {
    const text = toText(gradeReport(empty, { map: "m" }));
    expect(text).toContain("nothing was graded");
    expect(text).not.toContain("PASSED");
  });
});

describe("traffic figures", () => {
  const traffic = (model: "simple" | "realistic") => {
    const report = runReport();
    report.metrics.traffic = {
      model,
      stops: 40,
      signalStops: 30,
      signalDelaySeconds: 612.4,
      maxQueue: 6,
      meanQueued: 1.2,
      longestQueues: [],
      gridlocksResolved: 1,
    };
    return gradeReport(report, { map: "m" });
  };
  const line = "40 stops, 612s lost at signals, longest queue 6, 1 gridlocks resolved";

  it("are in the text and Markdown summaries of a realistic run only", () => {
    expect(toText(traffic("realistic"))).toContain(`Traffic: ${line}`);
    expect(toMarkdown(traffic("realistic"))).toContain(`| Traffic | ${line} |`);
    expect(toText(traffic("simple"))).not.toContain("Traffic:");
    expect(toMarkdown(traffic("simple"))).not.toContain("| Traffic |");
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
