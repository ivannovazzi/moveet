import { RoadNetwork } from "../modules/RoadNetwork";
import { VehicleManager } from "../modules/VehicleManager";
import { FleetManager } from "../modules/FleetManager";
import { IncidentManager } from "../modules/IncidentManager";
import { JobManager } from "../modules/JobManager";
import { SimulationClock } from "../modules/SimulationClock";
import { SimulationController } from "../modules/SimulationController";
import { splitIntoSteps, type SimulationEngine } from "../modules/SimulationEngine";
import { ScenarioManager } from "../modules/scenario/ScenarioManager";
import { setupDispatch, type Dispatch } from "../modules/dispatch";
import { WeatherManager } from "../modules/weather/WeatherManager";
import type { PathfindingWorkerFactory } from "../modules/PathfindingPool";
import type { JobAssignmentStrategy } from "@moveet/shared-types";
import { withOverrides, type AppConfig } from "../utils/config";
import { SimulationRandom } from "../utils/simulationRandom";

/**
 * Where simulated time starts when the caller does not say: a Monday, 07:00.
 * Fixed, because starting "today" would make a run depend on the day it ran.
 */
export const DEFAULT_SIM_START = new Date("2024-01-01T07:00:00.000Z");

export interface SimulationOptions {
  /** Path to the GeoJSON road network. */
  geojsonPath: string;
  seed: number;
  /** Default {@link DEFAULT_SIM_START}. */
  startTime?: Date;
  /** Read hours of the day in UTC, so every machine sees the same rush hour. Default true. */
  utc?: boolean;
  /** Settings that differ from the process configuration, for this simulation only. */
  config?: Partial<AppConfig>;
  /**
   * Wait for every route a step asked for before the next step (default). Off,
   * a run is faster on a large fleet but routes land whenever a worker is done,
   * so it is no longer reproducible.
   */
  lockstep?: boolean;
  /** Simulated seconds between job sweeps (SLA and pending-queue retry). */
  jobSweepSeconds?: number;
  /** Dispatch every job by this strategy, whatever the job asks for. */
  dispatchStrategy?: JobAssignmentStrategy;
  /** Starts the pathfinding workers; tests replace it. */
  createWorker?: PathfindingWorkerFactory;
}

/**
 * One self-contained simulation, advanced explicitly in simulated time.
 *
 * It owns its road network, clock, timers and random streams and mutates
 * nothing shared, so any number can run in one process, next to a live server
 * or to each other. Given the same options it produces the same events in the
 * same order: time comes from its clock, randomness from its seed, and routes
 * are applied at the end of the step that asked for them, in request order.
 *
 * Usage: `await ready()`, then `await advance(ms)` as often as needed, then
 * `await dispose()`.
 */
export class Simulation {
  readonly random: SimulationRandom;
  readonly clock: SimulationClock;
  readonly network: RoadNetwork;
  readonly fleets: FleetManager;
  readonly vehicles: VehicleManager;
  readonly incidents: IncidentManager;
  readonly controller: SimulationController;
  readonly jobs: JobManager;
  readonly dispatch: Dispatch;
  readonly weather: WeatherManager;
  readonly scenarios: ScenarioManager;
  private readonly lockstep: boolean;

  constructor(options: SimulationOptions) {
    const config = withOverrides(options.config ?? {});
    this.lockstep = options.lockstep ?? true;
    this.random = new SimulationRandom(options.seed);
    this.clock = new SimulationClock({
      startTime: options.startTime ?? DEFAULT_SIM_START,
      utc: options.utc ?? true,
    });

    this.network = new RoadNetwork(options.geojsonPath, {
      lockstepRouting: this.lockstep,
      createWorker: options.createWorker,
    });
    this.network.setTimeSource(() => this.clock.timeline());
    this.fleets = new FleetManager();
    this.vehicles = new VehicleManager(this.network, this.fleets, {
      config,
      random: this.random,
      clock: this.clock,
      stampTime: (now) => now,
      // The Prometheus gauge describes the live simulation.
      onUnroutedCount: () => undefined,
    });

    const { timers } = this.vehicles;
    const newId = this.random.uuid;
    this.incidents = new IncidentManager(this.clock, { timers, newId });
    this.controller = new SimulationController(this.vehicles, this.incidents, config);
    this.controller.connectIncidents();
    this.jobs = new JobManager(
      this.vehicles,
      { slaSeconds: config.jobSlaSeconds, pickupDwellSeconds: config.jobPickupDwellSeconds },
      {
        timers,
        newId,
        ...(options.jobSweepSeconds !== undefined
          ? { sweepIntervalMs: options.jobSweepSeconds * 1000 }
          : {}),
      }
    );
    this.dispatch = setupDispatch(this.jobs, this.vehicles, config, options.dispatchStrategy);
    // Never polls: a run must stay offline. It carries the `set_weather`
    // override of a scenario to routing and movement.
    this.weather = new WeatherManager({
      enabled: false,
      pollIntervalMs: 0,
      fetchTimeoutMs: 0,
      lat: 0,
      lon: 0,
    });
    this.weather.on("weather:changed", (state: { speedFactor: number }) => {
      this.network.setWeatherFactor(state.speedFactor);
    });
    this.scenarios = new ScenarioManager(
      this.vehicles,
      this.incidents,
      this.controller,
      this.jobs,
      this.weather,
      timers
    );
  }

  get engine(): SimulationEngine {
    return this.vehicles.engine;
  }

  /**
   * Gives the initial fleet its first routes. Rejects when routing cannot work
   * at all, e.g. because the worker bundle was not built.
   */
  async ready(): Promise<void> {
    this.network.assertRoutingAvailable();
    await this.settle();
  }

  /** Runs `simMs` of simulated time, settling after every engine step. */
  async advance(simMs: number): Promise<void> {
    const { count, stepMs } = splitIntoSteps(simMs);
    for (let i = 0; i < count; i++) {
      this.vehicles.step(stepMs);
      await this.settle();
    }
  }

  /**
   * Applies every route asked for so far (see {@link RoadNetwork.settleRouting})
   * and waits for an external dispatcher that has been asked, so that no simulated
   * time passes while it thinks.
   */
  async settle(): Promise<void> {
    while (true) {
      if (this.lockstep) await this.network.settleRouting();
      // Worker replies only land between macrotasks.
      else await new Promise<void>((resolve) => setImmediate(resolve));
      const decision = this.dispatch.rounds?.decision;
      if (!decision) return;
      await decision;
    }
  }

  /**
   * Awaits work that itself waits for routes (assigning a job, dispatching a
   * vehicle). Awaiting it directly would deadlock: in lockstep, routes are only
   * delivered by {@link settle}.
   */
  async whileSettling<T>(work: Promise<T>): Promise<T> {
    let finished = false;
    const done = () => {
      finished = true;
    };
    work.then(done, done);
    while (!finished) await this.settle();
    return work;
  }

  /** Stops timers and worker threads. The threads would keep the process alive. */
  async dispose(): Promise<void> {
    this.dispatch.dispose();
    this.jobs.dispose();
    this.incidents.stopCleanup();
    await this.network.shutdownWorkers();
  }
}
