import type { AssertionResult } from "../modules/scenario/assertions";
import { countOf, type ExternalDispatchStats } from "../modules/dispatch";
import type { ScenarioRunReport } from "./ScenarioRunner";
import type { TelemetryStats } from "./TelemetryPusher";

/**
 * How a run is reported.
 *
 * `ungraded` exists because a scenario with no assertions cannot fail, and a
 * green result that checked nothing is worse than no result: it has to look
 * different from a pass in every report.
 */
export type ScenarioVerdict = "passed" | "failed" | "ungraded";

/** The JSON artifact: the runner's report plus what only the CLI knows. */
export interface ScenarioCliReport extends ScenarioRunReport {
  verdict: ScenarioVerdict;
  /** One line per reason the run failed that is not an assertion or an action error. */
  failures: string[];
  /** The road network the run used, as the user would name it. */
  map: string;
  /** Vehicles, seed and so on are in the runner's report; this is the adapter push, when there was one. */
  telemetry?: TelemetryStats;
  /** Path of the saved recording, when one was kept. */
  recording?: string;
}

export interface GradeContext {
  map: string;
  requireAssertions?: boolean;
  telemetry?: TelemetryStats;
}

/** Turns a runner report into the graded CLI report. */
export function gradeReport(report: ScenarioRunReport, context: GradeContext): ScenarioCliReport {
  const failures: string[] = [];
  const graded = report.assertions.length > 0;
  if (!graded && context.requireAssertions) {
    failures.push("nothing was graded: the scenario has no assertions (--require-assertions)");
  }
  // The runner already fails such a run, but its report has no line saying why.
  const { routing } = report;
  if (routing.failed > 0) {
    failures.push(
      `${routing.failed} of ${routing.requested} route searches failed` +
        (routing.lastError ? `: ${routing.lastError}` : "")
    );
  }
  const { telemetry } = context;
  if (telemetry && telemetry.failedPushes > 0) {
    failures.push(
      `${telemetry.failedPushes} of ${telemetry.pushes} telemetry pushes failed: ${telemetry.lastError}`
    );
  }
  const passed = report.passed && failures.length === 0;
  const result = {
    ...report,
    passed,
    verdict: !passed ? "failed" : graded ? "passed" : "ungraded",
    failures,
    map: context.map,
    ...(telemetry ? { telemetry } : {}),
  };
  // Not enumerable in the runner's report, so the spread leaves it behind. Kept
  // that way: the JSON report is identical for the same seed and input.
  return Object.defineProperties(result, {
    wallMs: { value: report.wallMs, enumerable: false },
    dispatchLatenciesMs: { value: report.dispatchLatenciesMs, enumerable: false },
  }) as unknown as ScenarioCliReport;
}

const NOT_GRADED = "No assertions in this scenario, nothing was graded.";

/** The one-line result, shared by the terminal and Markdown reports. */
function headline(report: ScenarioCliReport): string {
  const total = report.assertions.length;
  if (report.verdict === "ungraded") return "NOT GRADED (nothing was graded: 0 assertions)";
  if (report.verdict === "passed") return `PASSED (${total} assertions)`;
  const failed = report.assertions.filter((a) => !a.passed).length;
  const routes = report.routing.failed;
  return (
    `FAILED (${failed}/${total} assertions, ${report.eventErrors.length} action errors` +
    `${routes > 0 ? `, ${routes} failed route searches` : ""})`
  );
}

function routingLine({ routing }: ScenarioCliReport): string {
  const { unroutedVehicles, unroutedVehicleIds: ids } = routing;
  const more = unroutedVehicles > ids.length ? ", ..." : "";
  return (
    `${routing.requested} requested, ${routing.routed} routed, ` +
    `${routing.noRoute} without a route, ${routing.superseded} superseded, ${routing.failed} failed` +
    (unroutedVehicles > 0
      ? `; ${unroutedVehicles} vehicles still unrouted at the end (${ids.join(", ")}${more})`
      : "")
  );
}

function trafficLine({ metrics: { traffic } }: ScenarioCliReport): string | undefined {
  if (!traffic || traffic.model === "simple") return undefined;
  return (
    `${traffic.stops} stops, ${traffic.signalDelaySeconds.toFixed(0)}s lost at signals, ` +
    `longest queue ${traffic.maxQueue}, ${traffic.gridlocksResolved} gridlocks resolved`
  );
}

/** What came of asking the external dispatcher. */
export function dispatchLine(stats: ExternalDispatchStats): string {
  const tally = (counts: Record<string, number>) => {
    const parts = Object.entries(counts).map(([kind, n]) => `${n} ${kind}`);
    return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
  };
  return (
    `${stats.rounds} rounds, ${countOf(stats.failures)} failed${tally(stats.failures)}, ` +
    `${countOf(stats.rejections)} plans refused${tally(stats.rejections)}, ` +
    `${stats.fallbackJobs} jobs left to the fallback` +
    (stats.lastError ? `; last problem: ${stats.lastError}` : "")
  );
}

function telemetryLine({ url, pushes, failedPushes, samples }: TelemetryStats): string {
  return `${samples} samples in ${pushes} pushes to ${url}, ${failedPushes} failed`;
}

/** The terminal summary. */
export function toText(report: ScenarioCliReport): string {
  const lines: string[] = [];
  const { scenario, metrics } = report;

  lines.push(`Scenario: ${scenario.name}`);
  lines.push(
    `  ${report.simSeconds}s simulated in ${report.wallMs}ms wall, ` +
      `${report.eventsExecuted}/${scenario.eventCount} events, seed ${report.seed}`
  );
  lines.push(`  Map: ${report.map}`);
  lines.push(
    `  Vehicles: ${metrics.vehicles.count}, ` +
      `avg ${metrics.vehicles.avgSpeedKph.toFixed(1)} km/h, ` +
      `${metrics.vehicles.totalDistanceKm.toFixed(2)} km driven`
  );
  lines.push(
    `  Jobs: ${metrics.jobs.total} created, ${metrics.jobs.complete} complete, ` +
      `${metrics.jobs.failed} failed, ${metrics.jobs.cancelled} cancelled, ` +
      `${metrics.jobs.unfinished} unfinished`
  );
  lines.push(`  Routing: ${routingLine(report)}`);
  if (report.routing.warning) lines.push(`  WARNING: ${report.routing.warning}`);
  const traffic = trafficLine(report);
  if (traffic) lines.push(`  Traffic: ${traffic}`);
  const { external } = report.dispatch;
  if (external) lines.push(`  External dispatcher: ${dispatchLine(external)}`);
  if (report.telemetry) lines.push(`  Telemetry: ${telemetryLine(report.telemetry)}`);
  if (report.recording) lines.push(`  Recording: ${report.recording}`);

  for (const error of report.eventErrors) {
    lines.push(`  ERROR at ${error.at}s (${error.action}): ${error.error}`);
  }
  if (report.assertions.length === 0) lines.push(`  ${NOT_GRADED}`);
  for (const assertion of report.assertions) {
    lines.push(`  ${assertion.passed ? "PASS" : "FAIL"} ${assertion.label}`);
    lines.push(`       expected ${assertion.expected}, got ${assertion.actual}`);
    if (assertion.detail) lines.push(`       ${assertion.detail}`);
  }
  for (const failure of report.failures) lines.push(`  FAIL ${failure}`);

  lines.push(headline(report));
  return lines.join("\n");
}

/** Escapes text for XML, dropping the control characters XML 1.0 cannot carry at all. */
function xml(value: string): string {
  return (
    value
      // biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to drop
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/\n/g, "&#10;")
  );
}

interface JUnitCase {
  name: string;
  outcome?: { tag: "failure" | "error" | "skipped"; message: string };
}

function assertionMessage(a: AssertionResult): string {
  return `expected ${a.expected}, got ${a.actual}${a.detail ? ` (${a.detail})` : ""}`;
}

/**
 * JUnit XML, the format CI test tabs read. One case per assertion; an action
 * that threw is an `error`, and a run that graded nothing is `skipped`, which
 * no CI reports as a passed test.
 */
export function toJUnit(report: ScenarioCliReport): string {
  const cases: JUnitCase[] = report.assertions.map((a) => ({
    name: a.label,
    ...(a.passed ? {} : { outcome: { tag: "failure", message: assertionMessage(a) } }),
  }));
  for (const e of report.eventErrors) {
    cases.push({
      name: `${e.action} at ${e.at}s`,
      outcome: { tag: "error", message: e.error },
    });
  }
  for (const failure of report.failures) {
    cases.push({ name: "run", outcome: { tag: "failure", message: failure } });
  }
  if (cases.length === 0) {
    cases.push({
      name: "assertions",
      outcome: { tag: "skipped", message: "nothing was graded: the scenario has no assertions" },
    });
  }

  const count = (tag: string) => cases.filter((c) => c.outcome?.tag === tag).length;
  const totals =
    `tests="${cases.length}" failures="${count("failure")}" ` +
    `errors="${count("error")}" skipped="${count("skipped")}" ` +
    `time="${(report.wallMs / 1000).toFixed(3)}"`;
  const suite = xml(report.scenario.name);
  const properties: [string, string | number][] = [
    ["verdict", report.verdict],
    ["seed", report.seed],
    ["map", report.map],
    ["vehicles", report.metrics.vehicles.count],
    ["simSeconds", report.simSeconds],
  ];

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="moveet" ${totals}>`,
    `  <testsuite name="${suite}" ${totals}>`,
    "    <properties>",
    ...properties.map(([k, v]) => `      <property name="${k}" value="${xml(String(v))}"/>`),
    "    </properties>",
  ];
  for (const { name, outcome } of cases) {
    const open = `    <testcase classname="${suite}" name="${xml(name)}"`;
    if (!outcome) {
      lines.push(`${open}/>`);
      continue;
    }
    lines.push(`${open}>`, `      <${outcome.tag} message="${xml(outcome.message)}"/>`);
    lines.push("    </testcase>");
  }
  lines.push("  </testsuite>", "</testsuites>", "");
  return lines.join("\n");
}

/** Keeps scenario-authored text from breaking out of a Markdown table cell or line. */
function md(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ");
}

/** A Markdown summary, written for a CI job page. */
export function toMarkdown(report: ScenarioCliReport): string {
  const { metrics } = report;
  const lines = [
    `## ${md(report.scenario.name)}: ${headline(report)}`,
    "",
    ...(report.scenario.description ? [md(report.scenario.description), ""] : []),
  ];

  if (report.assertions.length === 0) {
    lines.push(`**${NOT_GRADED}** This run is not evidence that anything works.`, "");
  } else {
    lines.push("| Result | Assertion | Expected | Actual |", "| --- | --- | --- | --- |");
    for (const a of report.assertions) {
      const actual = a.detail ? `${a.actual} (${a.detail})` : a.actual;
      lines.push(
        `| ${a.passed ? "pass" : "**FAIL**"} | ${md(a.label)} | ${md(a.expected)} | ${md(actual)} |`
      );
    }
    lines.push("");
  }

  const problems = [
    ...report.failures,
    ...report.eventErrors.map((e) => `${e.action} at ${e.at}s threw: ${e.error}`),
  ];
  if (problems.length > 0) lines.push(...problems.map((p) => `- **FAIL** ${md(p)}`), "");

  lines.push(
    "| Run | |",
    "| --- | --- |",
    `| Map | ${md(report.map)} |`,
    `| Seed | ${report.seed} |`,
    `| Vehicles | ${metrics.vehicles.count}, average ${metrics.vehicles.avgSpeedKph.toFixed(1)} km/h |`,
    `| Jobs | ${metrics.jobs.complete} of ${metrics.jobs.total} complete, ${metrics.jobs.failed} failed |`,
    `| Routing | ${md(routingLine(report))} |`,
    ...(report.routing.warning ? [`| Warning | ${md(report.routing.warning)} |`] : []),
    `| Timeline | ${report.eventsExecuted} of ${report.scenario.eventCount} events |`,
    `| Time | ${report.simSeconds}s simulated in ${(report.wallMs / 1000).toFixed(1)}s |`
  );
  const traffic = trafficLine(report);
  if (traffic) lines.push(`| Traffic | ${traffic} |`);
  const { external } = report.dispatch;
  if (external) lines.push(`| External dispatcher | ${md(dispatchLine(external))} |`);
  if (report.telemetry) lines.push(`| Telemetry | ${md(telemetryLine(report.telemetry))} |`);
  if (report.recording) lines.push(`| Recording | ${md(report.recording)} |`);
  lines.push("");
  return lines.join("\n");
}
