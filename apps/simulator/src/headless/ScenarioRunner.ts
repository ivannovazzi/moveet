import type { IncidentManager } from "../modules/IncidentManager";
import type { RoadNetwork } from "../modules/RoadNetwork";
import type { VehicleManager } from "../modules/VehicleManager";
import type { JobManager } from "../modules/JobManager";
import { averageKmh } from "../modules/Odometer";
import type { RoutingStats } from "../modules/RouteManager";
import type { PathfindingWorkerFactory } from "../modules/PathfindingPool";
import { evaluateAssertions } from "../modules/scenario/assertions";
import type { AssertionResult, ScenarioMetrics } from "../modules/scenario/assertions";
import { fleetUse, summariseJobs } from "../modules/scenario/jobMetrics";
import type { Scenario } from "../modules/scenario/types";
import type { DispatchConfig, ExternalDispatchStats, FleetUse } from "../modules/dispatch";
import { Simulation } from "../simulation/Simulation";
import type { AppConfig } from "../utils/config";
import { createLogger } from "../utils/logger";
import type { JobAssignmentStrategy } from "@moveet/shared-types";

const log = createLogger("scenario-runner");

/** Simulated milliseconds advanced per step when the caller doesn't say. */
const DEFAULT_STEP_MS = 1000;

/** Unrouted vehicles named in the report; the count is always complete. */
const MAX_UNROUTED_IDS = 20;

/** Share of the fleet without a route above which the report warns. */
const MANY_UNROUTED_SHARE = 0.1;

/** The live modules of a run, as handed to its observers. */
export interface ScenarioRunModules {
  roadNetwork: RoadNetwork;
  vehicleManager: VehicleManager;
  incidentManager: IncidentManager;
}

/**
 * Watches a run without steering it (recording, telemetry push). The run waits
 * for each hook, so an observer can pace it. However long a hook takes, a
 * watched run grades exactly like an unwatched one: nothing in the simulation
 * reads the wall clock or draws from a shared random source.
 */
export interface ScenarioRunObserver {
  /** Before the first step. Throwing here aborts the run. */
  onStart?(modules: ScenarioRunModules): void | Promise<void>;
  /** After every step, with the simulated milliseconds covered so far. */
  onStep?(simMs: number): void | Promise<void>;
}

export interface ScenarioRunnerOptions {
  /** The parsed, validated scenario to run. */
  scenario: Scenario;
  /** Path to the GeoJSON road network. */
  geojsonPath: string;
  /**
   * Synthetic vehicles to seed before the timeline starts. A scenario that
   * spawns its own fleet with `spawn_vehicles` can leave this at 0.
   */
  vehicles?: number;
  /** Simulated milliseconds per step. Default 1000. */
  stepMs?: number;
  /** RNG seed — the whole point of the harness is that this reproduces. */
  seed?: number;
  /**
   * Absolute start of the simulated window. Default: 2024-01-01T07:00Z. The hour
   * of the day is read in UTC, so a run does not depend on the machine's zone.
   */
  simStart?: Date;
  /**
   * Hard cap on simulated seconds, overriding the scenario's own `duration`.
   * Useful to smoke-test a long scenario in CI without editing the file.
   */
  maxSimSeconds?: number;
  /** Simulated seconds between job sweeps (SLA + pending-queue retry). */
  jobSweepSeconds?: number;
  /**
   * Whether each step waits for the routes it asked for. This is what makes a
   * run REPRODUCIBLE: A* runs on worker threads, so otherwise a route lands at
   * whatever step the worker happened to reply on. `0` turns the wait off, which
   * is faster on a large fleet but no longer deterministic. Any other value
   * means on; how long the wait takes is not limited, because a limit would let
   * a slow machine change the result.
   */
  drainPathfindingMs?: number;
  observers?: ScenarioRunObserver[];
  /** Dispatch every job by this strategy, whatever the scenario says. */
  strategy?: JobAssignmentStrategy;
  /** Dispatch settings that differ from the process configuration. */
  dispatch?: Partial<DispatchConfig & Pick<AppConfig, "idleVehicles">>;
  /** Starts the pathfinding workers; tests replace it. */
  createWorker?: PathfindingWorkerFactory;
}

/** Whether the fleet could be routed, and what happened to every route asked for. */
export interface ScenarioRoutingReport extends RoutingStats {
  /** Vehicles that asked for a route and still had none when the run ended. */
  unroutedVehicles: number;
  /** The first few of them. */
  unroutedVehicleIds: string[];
  /** Set when so many vehicles had no route that the run says little about the fleet. */
  warning?: string;
}

/** How the run's jobs were dispatched. */
export interface ScenarioDispatchReport {
  /** What decided jobs that did not say otherwise. */
  strategy: JobAssignmentStrategy;
  /** Requests to the external dispatcher and what came of them, when there is one. */
  external?: ExternalDispatchStats;
}

/** An action that threw while the timeline ran. */
export interface ScenarioEventError {
  at: number;
  action: string;
  error: string;
}

/** The full result of a headless scenario run — the CI artifact. */
export interface ScenarioRunReport {
  scenario: {
    name: string;
    description?: string;
    duration: number;
    eventCount: number;
    assertionCount: number;
  };
  seed: number;
  stepMs: number;
  steps: number;
  /** Simulated seconds actually covered. */
  simSeconds: number;
  eventsExecuted: number;
  /** True when the timeline ran to the authored duration. */
  completed: boolean;
  eventErrors: ScenarioEventError[];
  metrics: ScenarioMetrics;
  dispatch: ScenarioDispatchReport;
  routing: ScenarioRoutingReport;
  assertions: AssertionResult[];
  /**
   * Every assertion held, no action threw AND no route search broke down
   * (`routing.failed` is 0): a fleet that could not be routed proves nothing.
   * This is the exit code.
   */
  passed: boolean;
  /**
   * Wall-clock milliseconds the run took. Not enumerable, so it is left out of
   * the JSON: the serialized report is the same for the same seed and input.
   */
  wallMs: number;
  /**
   * Wall-clock milliseconds each request to the external dispatcher took. Not
   * enumerable, for the same reason.
   */
  dispatchLatenciesMs: readonly number[];
}

/**
 * Runs a scenario headlessly and grades it against its own assertions.
 *
 * The regression harness. It builds a {@link Simulation} (the same road network,
 * managers and fixed-step engine the live server runs on) and advances it on
 * simulated time only, exactly like {@link HeadlessRunner} does for recording
 * generation. The scenario's events fire on simulated time
 * (`ScenarioManager.advance`), so a 10-minute scenario grades in a second of CI
 * time and lands its events at the simulated seconds it authored, not wherever
 * the fast-forward happened to be.
 *
 * The fleet is always synthetic and seeded: a harness whose verdict depends on
 * whatever an external source returned today is not a regression test. The same
 * seed and input give a byte-identical report.
 */
export class ScenarioRunner {
  /** Current and longest run of stationary simulated seconds, per vehicle id. */
  private idleStreakSeconds = new Map<string, number>();
  private maxIdleSeconds = new Map<string, number>();
  /** Previous sampled true position, for the movement check in {@link sampleIdle}. */
  private lastPositions = new Map<string, [number, number]>();

  constructor(private readonly opts: ScenarioRunnerOptions) {}

  async run(): Promise<ScenarioRunReport> {
    const { scenario, geojsonPath } = this.opts;
    const stepMs = this.opts.stepMs ?? DEFAULT_STEP_MS;
    const seed = this.opts.seed ?? 1;

    if (stepMs <= 0) throw new Error("stepMs must be > 0");

    const simSecondsTarget = this.opts.maxSimSeconds ?? scenario.duration;
    const steps = Math.floor((simSecondsTarget * 1000) / stepMs);
    if (steps <= 0) throw new Error("The run covers no steps; raise maxSimSeconds or lower stepMs");

    const wallStart = Date.now();
    const simulation = new Simulation({
      geojsonPath,
      seed,
      startTime: this.opts.simStart,
      // Synthetic fleet only: no source, and exactly the count asked for.
      config: {
        vehicleCount: this.opts.vehicles ?? 0,
        vehicleTypes: undefined,
        adapterURL: "",
        ...this.opts.dispatch,
      },
      dispatchStrategy: this.opts.strategy,
      lockstep: this.opts.drainPathfindingMs !== 0,
      jobSweepSeconds: this.opts.jobSweepSeconds,
      createWorker: this.opts.createWorker,
    });

    try {
      const { vehicles, scenarios, dispatch, jobs } = simulation;

      const eventErrors: ScenarioEventError[] = [];
      scenarios.on("scenario:event-error", (payload: ScenarioEventError) => {
        eventErrors.push({ at: payload.at, action: payload.action, error: payload.error });
      });
      let completed = false;
      scenarios.on("scenario:completed", () => {
        completed = true;
      });

      const observers = this.opts.observers ?? [];
      const modules: ScenarioRunModules = {
        roadNetwork: simulation.network,
        vehicleManager: vehicles,
        incidentManager: simulation.incidents,
      };
      for (const observer of observers) await observer.onStart?.(modules);

      // The synthetic fleet asks for its first routes as it is built, so step 1
      // sees a routed fleet.
      await simulation.ready();

      scenarios.loadScenario(scenario);
      scenarios.startManual();

      log.info(
        `Running scenario "${scenario.name}": ${steps} steps @ ${stepMs}ms ` +
          `(${simSecondsTarget}s simulated), ${scenario.events.length} events, ` +
          `${scenario.assertions?.length ?? 0} assertions, seed ${seed}`
      );

      for (let step = 0; step < steps; step++) {
        // Timeline first: an event scheduled at this simulated second takes
        // effect before the vehicles move through it.
        await simulation.whileSettling(scenarios.advance(stepMs));
        await simulation.advance(stepMs);
        this.sampleIdle(vehicles, stepMs);
        for (const observer of observers) await observer.onStep?.((step + 1) * stepMs);
      }

      const simSeconds = (steps * stepMs) / 1000;
      const metrics = this.collectMetrics(vehicles, jobs, simSeconds, {
        now: simulation.clock.timeline(),
        use: dispatch.metrics.totals(),
      });
      const routing = this.collectRouting(vehicles);
      const assertions = evaluateAssertions(scenario.assertions ?? [], metrics);
      const passed =
        assertions.every((a) => a.passed) && eventErrors.length === 0 && routing.failed === 0;

      const report = {
        scenario: {
          name: scenario.name,
          description: scenario.description,
          duration: scenario.duration,
          eventCount: scenario.events.length,
          assertionCount: scenario.assertions?.length ?? 0,
        },
        seed,
        stepMs,
        steps,
        simSeconds,
        eventsExecuted: scenarios.getStatus().eventsExecuted,
        completed,
        eventErrors,
        metrics,
        dispatch: {
          strategy: jobs.defaultStrategy,
          ...(dispatch.rounds ? { external: dispatch.rounds.getStats() } : {}),
        },
        routing,
        assertions,
        passed,
      };
      return Object.defineProperties(report, {
        wallMs: { value: Date.now() - wallStart, enumerable: false },
        dispatchLatenciesMs: { value: dispatch.rounds?.getLatencies() ?? [], enumerable: false },
      }) as unknown as ScenarioRunReport;
    } finally {
      // Workers are not unref'd: without this a CLI run would hang after
      // printing its verdict, and a test run would leak threads per case.
      await simulation.dispose();
    }
  }

  private collectRouting(vehicles: VehicleManager): ScenarioRoutingReport {
    const stats = vehicles.routeManager.getRoutingStats();
    const unrouted = vehicles.routeManager.getUnroutedVehicleIds();
    if (stats.failed > 0) {
      log.error(
        `${stats.failed} of ${stats.requested} route searches failed, so this run cannot pass: ` +
          stats.lastError
      );
    }
    if (unrouted.length > 0) {
      log.warn(`${unrouted.length} vehicles had no route when the run ended`);
    }
    const fleetSize = vehicles.registry.getAll().size;
    return {
      ...stats,
      unroutedVehicles: unrouted.length,
      unroutedVehicleIds: unrouted.slice(0, MAX_UNROUTED_IDS),
      ...(unrouted.length > fleetSize * MANY_UNROUTED_SHARE
        ? {
            warning:
              `${unrouted.length} of ${fleetSize} vehicles had no route when the run ended; ` +
              "check that the map's roads connect and that vehicles are not placed on cut-off ones",
          }
        : {}),
    };
  }

  /**
   * Accumulates per-vehicle stationary streaks, in simulated seconds.
   *
   * Movement is judged by POSITION, not by the reported speed: a dwelling or
   * blocked vehicle can still carry a non-zero speed (the speed model floors it
   * at `minSpeed` while `dwellUntil` holds the vehicle in place), so a
   * speed-based check would report a parked fleet as healthy. True positions are
   * used, so an injected GPS fault cannot fake movement either.
   *
   * Sampled every step rather than read at the end, because "did anything get
   * stuck" is a question about the whole run: a vehicle that was stranded for
   * five minutes and then freed looks perfectly healthy in a final snapshot.
   */
  private sampleIdle(vehicleManager: VehicleManager, stepMs: number): void {
    const stepSeconds = stepMs / 1000;
    for (const vehicle of vehicleManager.getTrueVehicles()) {
      const [lat, lng] = vehicle.position;
      const previous = this.lastPositions.get(vehicle.id);
      const moved = previous === undefined || previous[0] !== lat || previous[1] !== lng;
      this.lastPositions.set(vehicle.id, [lat, lng]);

      const streak = moved ? 0 : (this.idleStreakSeconds.get(vehicle.id) ?? 0) + stepSeconds;
      this.idleStreakSeconds.set(vehicle.id, streak);
      this.maxIdleSeconds.set(
        vehicle.id,
        Math.max(this.maxIdleSeconds.get(vehicle.id) ?? 0, streak)
      );
    }
  }

  private collectMetrics(
    vehicleManager: VehicleManager,
    jobManager: JobManager,
    simSeconds: number,
    /** The simulated time it is, and how the fleet was used until then. */
    end: { now: number; use?: FleetUse } = { now: 0 }
  ): ScenarioMetrics {
    const stats = vehicleManager.analytics.getAllStats();
    const roster = vehicleManager.getTrueVehicles();
    let speedSum = 0;
    let distanceSum = 0;
    for (const vehicle of roster) {
      const vs = stats.get(vehicle.id);
      // A vehicle with no stats never ticked; it counts as 0 km/h rather than
      // being dropped, so a fleet that never moved cannot average away to a pass.
      if (!vs) continue;
      speedSum += averageKmh(vs.distanceTraveled, vs.activeTime);
      distanceSum += vs.distanceTraveled;
    }

    return {
      simSeconds,
      jobs: summariseJobs(jobManager.getJobs(), end.now),
      vehicles: {
        count: roster.length,
        avgSpeedKph: roster.length === 0 ? 0 : speedSum / roster.length,
        totalDistanceKm: distanceSum,
        maxIdleSecondsById: Object.fromEntries(this.maxIdleSeconds),
      },
      traffic: vehicleManager.getTrafficStats(),
      ...(end.use ? { fleetUse: fleetUse(end.use) } : {}),
    };
  }
}
