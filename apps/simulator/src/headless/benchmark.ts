import { percentile } from "../modules/scenario/assertions";
import { countOf, type ExternalDispatchStats } from "../modules/dispatch";
import type { RunStrategy } from "./dispatchArgs";
import { ScenarioRunner } from "./ScenarioRunner";
import type { ScenarioRunnerOptions, ScenarioRunReport } from "./ScenarioRunner";
import { dispatchLine } from "./reporters";

export interface BenchmarkOptions extends Omit<ScenarioRunnerOptions, "strategy" | "observers"> {
  strategies: readonly RunStrategy[];
  /** The road network as the user would name it. */
  map: string;
  /** Called before each run, for progress output. */
  onRun?(strategy: RunStrategy): void;
}

/** What one strategy made of the day. Times are simulated, so the same seed repeats them. */
export interface BenchmarkResult {
  strategy: RunStrategy;
  /** The scenario's own verdict on this run. */
  passed: boolean;
  jobs: {
    total: number;
    done: number;
    failed: number;
    unfinished: number;
    late: number;
  };
  /** Seconds jobs waited for their pickup once it could be served; null without jobs. */
  waitSeconds: { mean: number | null; p95: number | null };
  /** Driven for jobs. */
  distanceKm: number;
  /** The part of it driven to a pickup with nothing on board. */
  emptyKm: number;
  /** Share of the fleet's time a vehicle had a job, 0 to 1. */
  utilisation: number;
  external?: ExternalDispatchStats;
  /** What makes this run a poor basis for comparison. */
  problems: string[];
}

/** Real time, which differs from one benchmark to the next. */
export interface BenchmarkTiming {
  strategy: RunStrategy;
  wallMs: number;
  /** How long the external dispatcher took to answer; null when it was not asked. */
  dispatchLatencyMs: { requests: number; mean: number; p95: number; max: number } | null;
}

export interface BenchmarkReport {
  version: 1;
  scenario: string;
  map: string;
  seed: number;
  stepMs: number;
  simSeconds: number;
  vehicles: number;
  idleVehicles: string;
  /** Identical for the same scenario, seed, options and a dispatcher that answers alike. */
  results: BenchmarkResult[];
  timing: BenchmarkTiming[];
}

/**
 * Runs the same seeded scenario once per strategy, one after the other, so that
 * nothing but who decides differs between them.
 *
 * Vehicles without a job hold their position unless told otherwise: roaming ones
 * would start their next job from wherever chance took them, and the difference
 * between two strategies would be partly that.
 */
export async function runBenchmark(options: BenchmarkOptions): Promise<BenchmarkReport> {
  const { strategies, map, onRun, ...run } = options;
  if (strategies.length === 0) throw new Error("A benchmark needs at least one strategy");
  const idleVehicles = run.dispatch?.idleVehicles ?? "hold";
  const reports: Array<[RunStrategy, ScenarioRunReport]> = [];
  for (const strategy of strategies) {
    onRun?.(strategy);
    const report = await new ScenarioRunner({
      ...run,
      strategy,
      dispatch: {
        ...run.dispatch,
        idleVehicles,
        // Only its own run may talk to the dispatcher.
        ...(strategy === "external" ? {} : { externalDispatchUrl: "", dispatchStrategy: strategy }),
      },
    }).run();
    reports.push([strategy, report]);
  }
  const [, first] = reports[0];
  return {
    version: 1,
    scenario: first.scenario.name,
    map,
    seed: first.seed,
    stepMs: first.stepMs,
    simSeconds: first.simSeconds,
    vehicles: first.metrics.vehicles.count,
    idleVehicles,
    results: reports.map(([strategy, report]) => toResult(strategy, report)),
    timing: reports.map(([strategy, { wallMs, dispatchLatenciesMs }]) => ({
      strategy,
      wallMs,
      dispatchLatencyMs: latency(dispatchLatenciesMs),
    })),
  };
}

function toResult(strategy: RunStrategy, report: ScenarioRunReport): BenchmarkResult {
  const { jobs, fleetUse } = report.metrics;
  const { external } = report.dispatch;
  const waits = jobs.pickupWaitSeconds ?? [];
  const problems = [
    ...report.eventErrors.map((e) => `${e.action} at ${e.at}s failed: ${e.error}`),
    ...(report.routing.failed > 0
      ? [`${report.routing.failed} route searches failed: ${report.routing.lastError}`]
      : []),
    ...(report.routing.warning ? [report.routing.warning] : []),
    ...(external && (external.fallbackJobs > 0 || countOf(external.failures) > 0)
      ? [`not all of this is the external dispatcher's work: ${dispatchLine(external)}`]
      : []),
    ...(external?.refusedJobs
      ? [
          `${external.refusedJobs} jobs left undone because the external dispatcher's plans for them ` +
            `were refused: ${dispatchLine(external)}`,
        ]
      : []),
  ];
  return {
    strategy,
    passed: report.passed,
    jobs: {
      total: jobs.total,
      done: jobs.complete,
      failed: jobs.failed,
      unfinished: jobs.unfinished,
      late: jobs.late ?? 0,
    },
    waitSeconds: { mean: mean(waits), p95: percentile(waits, 95) },
    distanceKm: fleetUse?.jobKm ?? 0,
    emptyKm: fleetUse?.emptyKm ?? 0,
    utilisation: fleetUse?.utilisation ?? 0,
    ...(external ? { external } : {}),
    problems,
  };
}

function mean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, v) => sum + v, 0) / values.length;
}

function latency(values: readonly number[]): BenchmarkTiming["dispatchLatencyMs"] {
  if (values.length === 0) return null;
  return {
    requests: values.length,
    mean: mean(values)!,
    p95: percentile([...values], 95)!,
    max: values.reduce((most, v) => Math.max(most, v), 0),
  };
}

const minutes = (seconds: number | null) =>
  seconds === null ? "-" : `${(seconds / 60).toFixed(1)} min`;

/** The comparison table, one row per strategy. */
export function toTable(report: BenchmarkReport): string {
  const rows = report.results.map((result, i) => {
    const { jobs, waitSeconds, distanceKm, emptyKm } = result;
    const answered = report.timing[i].dispatchLatencyMs;
    return [
      result.strategy,
      `${jobs.done}/${jobs.total}`,
      String(jobs.late),
      minutes(waitSeconds.mean),
      minutes(waitSeconds.p95),
      `${distanceKm.toFixed(1)} km`,
      `${emptyKm.toFixed(1)} km`,
      `${(result.utilisation * 100).toFixed(0)}%`,
      answered ? `${answered.mean.toFixed(1)} / ${answered.p95.toFixed(1)} ms` : "-",
    ];
  });
  const header = [
    "Strategy",
    "Jobs done",
    "Late",
    "Wait mean",
    "Wait p95",
    "Distance",
    "Empty",
    "Utilisation",
    "Dispatch latency mean / p95",
  ];
  const widths = header.map((title, i) => Math.max(title.length, ...rows.map((r) => r[i].length)));
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i])))
      .join("  ")
      .trimEnd();
  return [
    `Benchmark: ${report.scenario}`,
    `  ${report.vehicles} vehicles, ${report.simSeconds}s simulated, seed ${report.seed}, map: ${report.map}`,
    "",
    line(header),
    line(widths.map((width) => "-".repeat(width))),
    ...rows.map(line),
    ...report.results.flatMap(({ strategy, problems }) =>
      problems.map((problem, i) => `${i === 0 ? "\n" : ""}WARNING ${strategy}: ${problem}`)
    ),
  ].join("\n");
}
