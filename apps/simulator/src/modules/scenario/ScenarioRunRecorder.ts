import { randomUUID } from "crypto";
import type {
  JobDTO,
  ScenarioAssertionResult,
  ScenarioRunError,
  ScenarioRunRecord,
  ScenarioRunResult,
  ScenarioRunSetup,
  ScenarioVerdict,
  TrafficStatsDTO,
  VehicleDTO,
  VehicleStats,
} from "@moveet/shared-types";
import { wallTimers, type TimerHandle, type Timers } from "../../utils/timers";
import type { TrafficFlow, TrafficTally } from "../traffic/TrafficFlow";
import { averageKmh } from "../Odometer";
import { evaluateAssertions, type ScenarioMetrics } from "./assertions";
import type { FleetUse } from "../dispatch";
import { noUse } from "../dispatch/DispatchMetrics";
import { addUse, fleetUse, summariseJobs } from "./jobMetrics";
import type { Scenario } from "./types";

/** How often the fleet is sampled for idle time and distance, in ms on the run's timers. */
const SAMPLE_INTERVAL_MS = 1000;

/** The slice of `VehicleManager` a run is measured on. */
export interface RunVehicleSource {
  /** True positions, so an injected GPS fault cannot fake movement. */
  getTrueVehicles(): VehicleDTO[];
  analytics: {
    getAllStats(): ReadonlyMap<string, Pick<VehicleStats, "distanceTraveled" | "activeTime">>;
  };
  routeManager: { getRoutingStats(): ScenarioRunResult["routing"] };
  /** Absent: the run has no traffic figures. */
  trafficFlow?: Pick<TrafficFlow, "startTally" | "stopTally">;
  getTrafficStats?(tally?: TrafficTally): TrafficStatsDTO;
}

/** The slice of `JobManager` a run is measured on. */
export interface RunJobSource {
  on(event: "job:created" | "job:updated", listener: (job: JobDTO) => void): unknown;
  off(event: "job:created" | "job:updated", listener: (job: JobDTO) => void): unknown;
}

/** Where a run happened; read once, when it starts. */
export interface RunContext {
  map: string | null;
  /** The seed the live simulation runs on, when it has one. */
  seed: number | null;
  setup?: ScenarioRunSetup;
}

export interface ScenarioRunRecorderOptions {
  vehicles: RunVehicleSource;
  jobs?: RunJobSource;
  /** Running totals of how the fleet was used. */
  fleetUse?: () => FleetUse;
  context?: () => RunContext;
  /** What samples are scheduled on: the simulation's timers, in the server. Default: real time. */
  timers?: Timers;
}

interface VehicleTrack {
  position: [number, number];
  idleSeconds: number;
  maxIdleSeconds: number;
  distanceKm: number;
  activeSeconds: number;
  /** Cumulative counters at the last sample, to take differences from. */
  lastDistance: number;
  lastActive: number;
}

interface ActiveRun {
  id: string;
  scenario: Scenario;
  context: RunContext;
  startedAt: number;
  elapsedMs: () => number;
  sampledAtMs: number;
  tracks: Map<string, VehicleTrack>;
  jobs: Map<string, JobDTO>;
  errors: ScenarioRunError[];
  /** Route searches that broke down during the run. */
  routing: ScenarioRunResult["routing"];
  /** Cumulative count of those at the last sample. */
  lastRoutingFailed: number;
  /** Counts the traffic of this run alone; paused with it. */
  traffic: TrafficTally | undefined;
  /** How the fleet was used during the run, and the running totals at the last sample. */
  fleetUse: FleetUse | null;
  lastFleetUse: FleetUse | null;
  /** Simulated time of the last sample. */
  simTime: number;
  timer: TimerHandle | null;
}

/**
 * Measures and grades a LIVE scenario run, with the same evaluator the headless
 * `ScenarioRunner` uses.
 *
 * The runner owns its whole world: fresh vehicles, fresh counters, no jobs but
 * the scenario's. A live run shares its world with whatever happened before it
 * and with the operator, so every figure here is a difference taken from the
 * start of the run, and only jobs the scenario itself created are counted.
 *
 * Time is the scenario's own elapsed time, read through a callback, so a paused
 * scenario accumulates no idle time.
 */
export class ScenarioRunRecorder {
  private active: ActiveRun | null = null;
  private last: ScenarioRunResult | null = null;
  private readonly timers: Timers;

  constructor(private readonly options: ScenarioRunRecorderOptions) {
    this.timers = options.timers ?? wallTimers;
  }

  /** Starts measuring. Returns the id of the new run. */
  begin(scenario: Scenario, elapsedMs: () => number): string {
    if (this.active) this.finish("stopped", 0);
    this.last = null;
    this.active = {
      id: randomUUID(),
      scenario,
      context: this.options.context?.() ?? { map: null, seed: null },
      // When it really happened, for the history. Simulated time restarts with the
      // server and can run ahead of the wall clock, so runs would sort wrongly by it.
      startedAt: Date.now(),
      elapsedMs,
      sampledAtMs: elapsedMs(),
      tracks: new Map(),
      jobs: new Map(),
      errors: [],
      routing: { failed: 0 },
      lastRoutingFailed: this.options.vehicles.routeManager.getRoutingStats().failed,
      traffic: this.options.vehicles.trafficFlow?.startTally(),
      fleetUse: this.options.fleetUse ? noUse() : null,
      lastFleetUse: this.options.fleetUse?.() ?? null,
      simTime: this.timers.now(),
      timer: null,
    };
    this.options.jobs?.on("job:updated", this.onJobUpdated);
    this.sample();
    this.startSampling(this.active);
    return this.active.id;
  }

  /** Forgets the last result, when another scenario is loaded. */
  clear(): void {
    if (this.active) this.finish("stopped", 0);
    this.last = null;
  }

  /** Stops sampling while the scenario is paused. */
  suspend(): void {
    if (!this.active?.timer) return;
    this.sample();
    this.pauseTraffic(this.active);
    this.timers.clear(this.active.timer);
    this.active.timer = null;
  }

  unsuspend(): void {
    if (!this.active || this.active.timer) return;
    // Vehicles kept driving while the scenario was paused; that is not the run's.
    this.active.lastFleetUse = this.options.fleetUse?.() ?? null;
    this.active.lastRoutingFailed = this.options.vehicles.routeManager.getRoutingStats().failed;
    const stats = this.options.vehicles.analytics.getAllStats();
    for (const [id, track] of this.active.tracks) {
      track.lastDistance = stats.get(id)?.distanceTraveled ?? 0;
      track.lastActive = stats.get(id)?.activeTime ?? 0;
    }
    if (this.active.traffic) this.options.vehicles.trafficFlow?.startTally(this.active.traffic);
    this.startSampling(this.active);
  }

  private pauseTraffic(run: ActiveRun): void {
    if (run.traffic) this.options.vehicles.trafficFlow?.stopTally(run.traffic);
  }

  private startSampling(run: ActiveRun): void {
    run.timer = this.timers.setInterval(() => this.sample(), SAMPLE_INTERVAL_MS);
  }

  /**
   * Runs `create` and claims the jobs it creates for this run. `JobManager`
   * announces a job synchronously, before it starts assigning it, so listening
   * for the duration of the call tells the scenario's jobs from an operator's.
   */
  captureJobs<T>(create: () => T): T {
    const run = this.active;
    const source = this.options.jobs;
    if (!run || !source) return create();
    const claim = (job: JobDTO) => run.jobs.set(job.id, job);
    source.on("job:created", claim);
    try {
      return create();
    } finally {
      source.off("job:created", claim);
    }
  }

  /** Records a failed action. Ignored when `runId` is no longer the run in progress. */
  addError(runId: string | undefined, error: ScenarioRunError): void {
    if (this.active && this.active.id === runId) this.active.errors.push(error);
  }

  get runId(): string | undefined {
    return this.active?.id;
  }

  /** The run in progress, or the last one; `null` when there was none. */
  result(): ScenarioRunResult | null {
    return this.active ? grade(this.active, "running", this.collect(this.active)) : this.last;
  }

  /** Ends the run and grades it. `null` when no run was in progress. */
  finish(outcome: "completed" | "stopped", eventsExecuted: number): ScenarioRunRecord | null {
    const run = this.active;
    if (!run) return null;
    if (run.timer) {
      this.sample();
      this.timers.clear(run.timer);
    }
    this.options.jobs?.off("job:updated", this.onJobUpdated);
    this.pauseTraffic(run);
    this.active = null;

    const metrics = this.collect(run);
    const result = grade(run, outcome, metrics);
    this.last = result;
    const { scenario } = run;
    return {
      id: run.id,
      scenario: {
        name: scenario.name,
        description: scenario.description,
        duration: scenario.duration,
        eventCount: scenario.events.length,
        assertionCount: result.assertions.length,
      },
      seed: run.context.seed,
      map: run.context.map,
      startedAt: new Date(run.startedAt).toISOString(),
      endedAt: new Date().toISOString(),
      outcome,
      verdict: result.verdict,
      assertionsPassed: result.assertions.filter((a) => a.state === "passed").length,
      eventErrorCount: result.eventErrors.length,
      eventsExecuted,
      elapsedSeconds: metrics.simSeconds,
      metrics,
      assertions: result.assertions,
      eventErrors: result.eventErrors,
      routing: result.routing,
      ...(run.context.setup ? { setup: run.context.setup } : {}),
    };
  }

  private onJobUpdated = (job: JobDTO): void => {
    if (this.active?.jobs.has(job.id)) this.active.jobs.set(job.id, job);
  };

  private sample(): void {
    const run = this.active;
    if (!run) return;
    const now = run.elapsedMs();
    const seconds = (now - run.sampledAtMs) / 1000;
    run.sampledAtMs = now;
    run.simTime = this.timers.now();
    if (run.fleetUse && run.lastFleetUse && this.options.fleetUse) {
      const use = this.options.fleetUse();
      run.fleetUse = addUse(run.fleetUse, use, run.lastFleetUse);
      run.lastFleetUse = use;
    }
    const stats = this.options.vehicles.analytics.getAllStats();

    const { failed, lastError } = this.options.vehicles.routeManager.getRoutingStats();
    // As below: a count that went down was reset, so all of it is new.
    const broken = failed >= run.lastRoutingFailed ? failed - run.lastRoutingFailed : failed;
    run.lastRoutingFailed = failed;
    if (broken > 0) run.routing = { failed: run.routing.failed + broken, lastError };

    for (const vehicle of this.options.vehicles.getTrueVehicles()) {
      const [lat, lng] = vehicle.position;
      const distance = stats.get(vehicle.id)?.distanceTraveled ?? 0;
      const active = stats.get(vehicle.id)?.activeTime ?? 0;
      const track = run.tracks.get(vehicle.id);
      if (!track) {
        // Present at the start: count from here. Spawned since: count it all.
        const fromStart = seconds > 0;
        run.tracks.set(vehicle.id, {
          position: [lat, lng],
          idleSeconds: 0,
          maxIdleSeconds: 0,
          distanceKm: fromStart ? distance : 0,
          activeSeconds: fromStart ? active : 0,
          lastDistance: distance,
          lastActive: active,
        });
        continue;
      }
      const moved = track.position[0] !== lat || track.position[1] !== lng;
      track.position = [lat, lng];
      track.idleSeconds = moved ? 0 : track.idleSeconds + seconds;
      track.maxIdleSeconds = Math.max(track.maxIdleSeconds, track.idleSeconds);
      // A counter that went down was reset, so all of it is new.
      track.distanceKm += distance >= track.lastDistance ? distance - track.lastDistance : distance;
      track.activeSeconds += active >= track.lastActive ? active - track.lastActive : active;
      track.lastDistance = distance;
      track.lastActive = active;
    }
  }

  /** The metrics as of the last sample, in the shape the evaluator reads. */
  private collect(run: ActiveRun): ScenarioMetrics {
    // The headless runner averages over the roster it ends with; so does this.
    const roster = this.options.vehicles.getTrueVehicles();
    let speedSum = 0;
    let distanceSum = 0;
    for (const { id } of roster) {
      const track = run.tracks.get(id);
      if (!track) continue;
      distanceSum += track.distanceKm;
      speedSum += averageKmh(track.distanceKm, track.activeSeconds);
    }

    return {
      simSeconds: run.elapsedMs() / 1000,
      jobs: summariseJobs([...run.jobs.values()], run.simTime),
      vehicles: {
        count: roster.length,
        avgSpeedKph: roster.length === 0 ? 0 : speedSum / roster.length,
        totalDistanceKm: distanceSum,
        maxIdleSecondsById: Object.fromEntries(
          [...run.tracks].map(([id, track]) => [id, track.maxIdleSeconds])
        ),
      },
      traffic: this.options.vehicles.getTrafficStats?.(run.traffic),
      ...(run.fleetUse ? { fleetUse: fleetUse(run.fleetUse) } : {}),
    };
  }
}

function grade(
  run: ActiveRun,
  outcome: ScenarioRunResult["outcome"],
  metrics: ScenarioMetrics
): ScenarioRunResult {
  const assertions = evaluateAssertions(run.scenario.assertions ?? [], metrics).map(
    ({ passed, ...rest }): ScenarioAssertionResult => ({
      ...rest,
      state:
        outcome === "running"
          ? "pending"
          : outcome === "stopped"
            ? "skipped"
            : passed
              ? "passed"
              : "failed",
    })
  );
  return {
    runId: run.id,
    outcome,
    verdict: verdictOf(assertions, run, outcome),
    assertions,
    eventErrors: [...run.errors],
    routing: run.routing,
  };
}

/**
 * Same rule as the headless runner's exit code (every assertion held, no action
 * threw and no route search broke down), except that nothing to grade is
 * `not_graded`, not a pass.
 */
function verdictOf(
  assertions: ScenarioAssertionResult[],
  { errors, routing }: Pick<ActiveRun, "errors" | "routing">,
  outcome: ScenarioRunResult["outcome"]
): ScenarioVerdict {
  if (assertions.length === 0 || outcome === "stopped") return "not_graded";
  if (outcome === "running") return "pending";
  const ran = errors.length === 0 && routing.failed === 0;
  return ran && assertions.every((a) => a.state === "passed") ? "passed" : "failed";
}
