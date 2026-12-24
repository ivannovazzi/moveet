import { fork } from "child_process";
import { randomUUID } from "crypto";
import { EventEmitter } from "events";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import type {
  RepeatableRunOptions,
  RepeatableRunStatus,
  ScenarioRunRecord,
} from "@moveet/shared-types";
import type { ScenarioRunReport } from "../../headless/ScenarioRunner";
import type { ScenarioRunMessage, ScenarioRunRequest } from "../../workers/scenario-run-child";
import { createLogger } from "../../utils/logger";
import type { Scenario } from "./types";

const log = createLogger("repeatable-run");

/** A run in progress. */
export interface RunHandle {
  /** The report, or why there is none. */
  result: Promise<ScenarioRunReport>;
  cancel(): void;
}

/** Runs one scenario from a seed, away from the live simulation. */
export type RepeatableRunner = (
  request: ScenarioRunRequest,
  onProgress: (progress: number) => void
) => RunHandle;

/** Seed of a run that names none, as on the command line. */
const DEFAULT_SEED = 1;

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The bundled child (`npm run build:worker`): next to the bundled server, or in the app's dist. */
function childScript(): string {
  const candidates = [
    path.join(HERE, "..", "..", "..", "dist", "workers", "scenario-run-child.mjs"),
    path.join(HERE, "workers", "scenario-run-child.mjs"),
  ];
  return candidates.find((file) => fs.existsSync(file)) ?? candidates[0];
}

/** Runs each scenario in a child process, so the live simulation keeps its pace. */
export function forkRunner(script = childScript()): RepeatableRunner {
  return (request, onProgress) => {
    const child = fork(script, [], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let lastLine = "";
    const collect = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (!line.trim()) continue;
        log.debug(line);
        lastLine = line;
      }
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);

    const result = new Promise<ScenarioRunReport>((resolve, reject) => {
      child.on("message", (message: ScenarioRunMessage) => {
        if (message.type === "progress") onProgress(message.progress);
        else if (message.type === "done") resolve(message.report);
        else reject(new Error(message.message));
      });
      child.on("error", reject);
      // `close`, not `exit`: by then every message has been delivered.
      child.on("close", (code, signal) =>
        reject(
          new Error(`The run's process ended early (${signal ?? `code ${code}`}): ${lastLine}`)
        )
      );
    });
    child.send({ type: "start", request });
    return { result, cancel: () => void child.kill() };
  };
}

export interface RepeatableRunsOptions {
  /** The map a run that starts now takes place on. */
  map: () => { id: string; geojsonPath: string };
  runner?: RepeatableRunner;
}

/**
 * Runs scenarios from a seed next to the live simulation, one at a time: the
 * same seed, scenario, map and settings give the same result.
 *
 * Emits `run` with the record of a finished run, then `status` on every change.
 */
export class RepeatableRuns extends EventEmitter {
  private current: RepeatableRunStatus = { state: "idle", progress: 0 };
  private handle: RunHandle | null = null;
  private readonly runner: RepeatableRunner;

  constructor(private readonly options: RepeatableRunsOptions) {
    super();
    this.runner = options.runner ?? forkRunner();
  }

  status(): RepeatableRunStatus {
    return this.current;
  }

  /** @throws {Error} When another one is still going. */
  start(
    scenario: Scenario,
    { seed = DEFAULT_SEED, vehicles = 0, strategy }: RepeatableRunOptions = {}
  ): RepeatableRunStatus {
    if (this.handle) throw new Error("A repeatable run is already in progress");
    const map = this.options.map();
    const startedAt = new Date().toISOString();
    const handle = this.runner(
      { scenario, geojsonPath: path.resolve(map.geojsonPath), seed, vehicles, strategy },
      (progress) => {
        if (this.handle === handle) this.update({ progress });
      }
    );
    this.handle = handle;
    this.current = { state: "running", scenario: scenario.name, seed, progress: 0 };
    this.update({});
    handle.result.then(
      (report) => {
        if (this.handle !== handle) return;
        this.handle = null;
        const record = recordOf(report, {
          map: map.id,
          vehicles,
          forced: strategy !== undefined,
          startedAt,
        });
        this.emit("run", record);
        this.update({
          state: "completed",
          progress: 1,
          setup: record.setup,
          runId: record.id,
          verdict: record.verdict,
        });
      },
      (error: unknown) => {
        if (this.handle !== handle) return;
        this.handle = null;
        const message = error instanceof Error ? error.message : String(error);
        log.error(`Repeatable run of "${scenario.name}" failed: ${message}`);
        this.update({ state: "failed", error: message });
      }
    );
    return this.current;
  }

  /** False when none is in progress. */
  cancel(): boolean {
    if (!this.handle) return false;
    this.handle.cancel();
    this.handle = null;
    this.update({ state: "cancelled" });
    return true;
  }

  private update(change: Partial<RepeatableRunStatus>): void {
    this.current = { ...this.current, ...change };
    this.emit("status", this.current);
  }
}

/** The report as the run history keeps it, graded by the history's rules. */
function recordOf(
  report: ScenarioRunReport,
  run: { map: string; vehicles: number; forced: boolean; startedAt: string }
): ScenarioRunRecord {
  const assertions = report.assertions.map(({ passed, ...rest }) => ({
    ...rest,
    state: passed ? ("passed" as const) : ("failed" as const),
  }));
  const { failed, lastError } = report.routing;
  return {
    id: randomUUID(),
    scenario: report.scenario,
    seed: report.seed,
    map: run.map,
    startedAt: run.startedAt,
    endedAt: new Date().toISOString(),
    outcome: "completed",
    verdict: assertions.length === 0 ? "not_graded" : report.passed ? "passed" : "failed",
    assertionsPassed: assertions.filter((a) => a.state === "passed").length,
    eventErrorCount: report.eventErrors.length,
    eventsExecuted: report.eventsExecuted,
    elapsedSeconds: report.simSeconds,
    metrics: report.metrics,
    assertions,
    eventErrors: report.eventErrors,
    routing: { failed, ...(lastError === undefined ? {} : { lastError }) },
    setup: {
      mode: "repeatable",
      strategy: report.dispatch.strategy,
      forced: run.forced,
      vehicles: run.vehicles,
    },
  };
}
