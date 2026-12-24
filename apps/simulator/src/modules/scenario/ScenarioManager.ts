import { EventEmitter } from "events";
import type { VehicleManager } from "../VehicleManager";
import type { IncidentManager } from "../IncidentManager";
import type { JobManager } from "../JobManager";
import type { SimulationController } from "../SimulationController";
import type { WeatherManager } from "../weather/WeatherManager";
import {
  scenarioSchema,
  type Scenario,
  type ScenarioEvent,
  type ScenarioStatus,
  type ScenarioState,
  type SpawnVehiclesAction,
  type CreateIncidentAction,
  type CreateJobAction,
  type DispatchAction,
  type SetTrafficProfileAction,
  type ClearIncidentsAction,
  type SetOptionsAction,
  type SetWeatherAction,
  type AddConditionAction,
  type RemoveConditionAction,
  type RelocateVehicleAction,
} from "./types";
import type { ScenarioEventPayload, ScenarioRunResult } from "@moveet/shared-types";
import type { ConditionDTO, ConditionSpec, VehicleType } from "../../types";
import type { ScenarioRunRecorder } from "./ScenarioRunRecorder";
import { createLogger } from "../../utils/logger";
import { wallTimers, type TimerHandle, type Timers } from "../../utils/timers";

const log = createLogger("scenario");

/**
 * Which clock drives event execution.
 *
 * `wall` is the operator-facing mode: timers fire on the injected
 * {@link Timers}. The server passes the simulation's, so at 10x a scenario plays
 * ten times faster and it waits while the simulation is stopped. `manual` is the
 * headless mode: no timers exist and the caller advances simulated time in
 * explicit steps, exactly like {@link VehicleManager.advance}. The two never mix
 * — `start()` selects one, `startManual()` the other.
 */
type ClockMode = "wall" | "manual";

export class ScenarioManager extends EventEmitter {
  private scenario: Scenario | null = null;
  private state: ScenarioState = "idle";
  /** Whether a `set_weather` event of the current run set a weather override. */
  private weatherOverridden = false;
  /**
   * Ids of conditions the current run added, removed again on stop, reset or
   * completion. An id leaves the set as soon as its condition is gone (expired,
   * or removed by anyone), so a later condition reusing the id is not ours.
   */
  private scenarioConditions = new Set<string>();
  private watchingConditions = false;
  private startTime: number = 0; // timers' ms when scenario started
  private pausedAt: number = 0; // elapsed ms when paused
  private eventIndex: number = 0; // next event to execute
  private eventsExecuted: number = 0;
  private pendingTimer: TimerHandle | null = null;
  private completionTimer: TimerHandle | null = null;
  private clockMode: ClockMode = "wall";
  private manualElapsed = 0; // elapsed simulated ms, manual mode only
  /** Told that the live run is over; what it returns goes with the announcement. */
  private onEnd: (() => Pick<ScenarioEventPayload, "tempo">) | null = null;
  /** Grades live runs. Absent in headless runs, which grade themselves. */
  private recorder: ScenarioRunRecorder | null = null;

  constructor(
    private vehicleManager: VehicleManager,
    private incidentManager: IncidentManager,
    private simulationController: SimulationController,
    /**
     * Optional so the live wiring order and existing callers are unaffected;
     * a scenario carrying `create_job` events needs it (see
     * {@link handleCreateJob}).
     */
    private jobManager?: JobManager,
    /**
     * Optional, same reasoning as `jobManager`; a scenario carrying
     * `set_weather` events needs it (see {@link handleSetWeather}).
     */
    private weatherManager?: WeatherManager,
    private timers: Timers = wallTimers
  ) {
    super();
  }

  // ─── Public API ──────────────────────────────────────────────────

  /**
   * Attaches the recorder that measures and grades live runs. Its result is
   * reported by {@link getStatus} and on `scenario:completed`/`scenario:stopped`,
   * and the full record is emitted as `scenario:run` just before either.
   */
  setRunRecorder(recorder: ScenarioRunRecorder): void {
    this.recorder = recorder;
  }

  /**
   * Validates and stores a scenario. Does not start execution.
   * @throws {Error} If scenario fails validation
   */
  loadScenario(scenario: Scenario): void {
    // Re-validate to be safe (scenario may have been constructed in code)
    const parsed = scenarioSchema.parse(scenario);
    this.replaceScenario(parsed);
  }

  /**
   * Parses raw JSON, validates against schema, stores, and returns the parsed scenario.
   * @throws {Error} If JSON is invalid or fails schema validation
   */
  loadScenarioFromJSON(json: unknown): Scenario {
    const parsed = scenarioSchema.parse(json);
    this.replaceScenario(parsed);
    return parsed;
  }

  /** A scenario still in progress is stopped, so its clients and its run hear about it. */
  private replaceScenario(scenario: Scenario): void {
    if (this.state !== "idle") this.stop();
    scenario.events.sort((a, b) => a.at - b.at);
    this.scenario = scenario;
    this.resetState();
    this.recorder?.clear();
  }

  /**
   * Begins executing scenario events from the beginning. `onEnd` is called once,
   * when the run completes or is stopped, just before that is announced.
   * @throws {Error} If no scenario is loaded or scenario is already running
   */
  start(onEnd?: () => Pick<ScenarioEventPayload, "tempo">): void {
    if (!this.scenario) {
      throw new Error("No scenario loaded");
    }
    if (this.state === "running") {
      throw new Error("Scenario is already running");
    }

    // Starting over from a pause ends the paused run.
    if (this.state === "paused") this.stop();
    this.resetState();
    this.state = "running";
    this.clockMode = "wall";
    this.startTime = this.timers.now();
    this.onEnd = onEnd ?? null;
    this.applyTrafficModel(this.scenario);
    this.recorder?.begin(this.scenario, () => this.elapsed());

    this.emit("scenario:started", {
      name: this.scenario.name,
      eventCount: this.scenario.events.length,
    });

    this.scheduleNextEvent();
  }

  /**
   * Begins executing the scenario on a MANUAL clock: no timers are armed, and
   * nothing happens until {@link advance} is called.
   *
   * This is the headless seam the regression harness runs on — the deterministic,
   * explicit-`dt` counterpart of {@link start}, and the scenario-level mirror of
   * {@link VehicleManager.advance}. It exists because a scenario driven by
   * `setTimeout` cannot be fast-forwarded: a 10-minute scenario would take 10
   * minutes of CI wall-clock, and its events would land at whatever simulated
   * time the fast-forward happened to have reached.
   *
   * @throws {Error} If no scenario is loaded or one is already running.
   */
  startManual(): void {
    if (!this.scenario) {
      throw new Error("No scenario loaded");
    }
    if (this.state === "running") {
      throw new Error("Scenario is already running");
    }

    this.resetState();
    this.state = "running";
    this.clockMode = "manual";
    this.applyTrafficModel(this.scenario);

    this.emit("scenario:started", {
      name: this.scenario.name,
      eventCount: this.scenario.events.length,
    });
  }

  /** Like a `set_options` event, the choice stays in force after the run. */
  private applyTrafficModel({ trafficModel }: Scenario): void {
    if (trafficModel) this.vehicleManager.setOptions({ trafficModel });
  }

  /**
   * Advances the scenario by `deltaMs` of SIMULATED time, executing every event
   * that has come due, in order. Manual mode only; a no-op otherwise.
   *
   * Awaits each action, so an async one (`dispatch` pathfinds, `create_job`
   * assigns a vehicle) has finished before the next event or the caller's next
   * simulation step runs. Emits `scenario:completed` once the last event has run
   * AND the authored duration has elapsed, same as the timer path.
   */
  async advance(deltaMs: number): Promise<void> {
    if (this.clockMode !== "manual" || this.state !== "running" || !this.scenario) return;

    this.manualElapsed += deltaMs;
    const events = this.scenario.events;

    while (
      this.eventIndex < events.length &&
      events[this.eventIndex].at * 1000 <= this.manualElapsed
    ) {
      const event = events[this.eventIndex];
      // One failing action must not abandon the rest of the timeline — but it is
      // reported, because a harness that silently skipped a dispatch would grade
      // a scenario that never actually ran.
      try {
        await this.executeEvent(event);
      } catch (error) {
        this.emitEventError(event, error, this.eventIndex);
      }
      this.eventIndex++;
      this.eventsExecuted++;
      // An action can stop the scenario (or a caller can, from a listener);
      // stopping mid-step must not keep draining the timeline.
      if (this.state !== "running") return;
    }

    if (this.eventIndex >= events.length && this.manualElapsed >= this.scenario.duration * 1000) {
      this.handleCompleted();
    }
  }

  /**
   * Pauses scenario execution. Independent of simulation pause.
   * @throws {Error} If no scenario is currently running
   */
  pause(): void {
    if (this.state !== "running") {
      throw new Error("No scenario is running");
    }

    this.pausedAt = this.elapsed();
    this.recorder?.suspend();
    this.clearTimers();
    this.state = "paused";

    this.emit("scenario:paused", {
      elapsed: this.pausedAt,
      nextEventIndex: this.eventIndex,
    });
  }

  /**
   * Resumes scenario execution from paused position.
   */
  resume(): void {
    if (this.state !== "paused") return;

    this.startTime = this.timers.now() - this.pausedAt;
    this.state = "running";
    this.recorder?.unsuspend();

    this.emit("scenario:resumed", {
      elapsed: this.pausedAt,
      nextEventIndex: this.eventIndex,
    });

    // In manual mode there is no timer to re-arm: the caller's next `advance`
    // picks the timeline back up where it left off.
    if (this.clockMode === "wall") this.scheduleNextEvent();
  }

  /**
   * Stops scenario execution and resets to idle.
   * @throws {Error} If no scenario is currently running or paused
   */
  stop(): void {
    if (this.state === "idle") {
      throw new Error("No scenario is running");
    }

    const name = this.scenario?.name ?? "";
    const executed = this.eventsExecuted;

    const run = this.finishRun("stopped");
    this.clearTimers();
    this.clearScenarioWeather();
    this.clearScenarioConditions();
    this.state = "idle";
    this.eventIndex = 0;
    this.eventsExecuted = 0;
    this.startTime = 0;
    this.pausedAt = 0;
    this.manualElapsed = 0;
    this.clockMode = "wall";

    this.emit("scenario:stopped", {
      name,
      eventsExecuted: executed,
      ...(run ? { run } : {}),
      ...this.end(),
    });
  }

  private end(): Pick<ScenarioEventPayload, "tempo"> | undefined {
    const { onEnd } = this;
    this.onEnd = null;
    return onEnd?.();
  }

  /** The scenario that is loaded, if any. */
  getScenario(): Scenario | null {
    return this.scenario;
  }

  /**
   * Returns current scenario execution status.
   */
  getStatus(): ScenarioStatus {
    const events = this.scenario?.events ?? [];
    const upcomingStart = this.eventIndex;
    const upcomingEnd = Math.min(upcomingStart + 5, events.length);
    const upcoming = events.slice(upcomingStart, upcomingEnd).map((e) => ({
      at: e.at,
      type: e.action.type,
    }));

    return {
      state: this.state,
      scenario: this.scenario
        ? {
            name: this.scenario.name,
            duration: this.scenario.duration,
            eventCount: this.scenario.events.length,
            description: this.scenario.description,
            assertionCount: this.scenario.assertions?.length ?? 0,
            ownFleet: this.scenario.events.some((e) => e.action.type === "spawn_vehicles"),
          }
        : null,
      elapsed: this.state === "idle" ? 0 : this.elapsed() / 1000,
      eventIndex: this.eventIndex,
      eventsExecuted: this.eventsExecuted,
      upcomingEvents: upcoming,
      simulationRunning: this.vehicleManager.isRunning(),
      run: this.recorder?.result() ?? null,
    };
  }

  // ─── Internal ────────────────────────────────────────────────────

  /**
   * Ends the run in progress, if any: announces its record (before the caller
   * announces the end, so whoever stores records has it by the time a client
   * reacts) and returns its grade.
   */
  private finishRun(outcome: "completed" | "stopped"): ScenarioRunResult | null {
    const record = this.recorder?.finish(outcome, this.eventsExecuted);
    if (!record) return null;
    this.emit("scenario:run", record);
    return this.recorder?.result() ?? null;
  }

  private elapsed(): number {
    if (this.clockMode === "manual") return this.manualElapsed;
    if (this.state === "paused") return this.pausedAt;
    if (this.state === "running") return this.timers.now() - this.startTime;
    return 0;
  }

  private resetState(): void {
    this.clearTimers();
    this.clearScenarioWeather();
    this.clearScenarioConditions();
    this.state = "idle";
    this.eventIndex = 0;
    this.eventsExecuted = 0;
    this.startTime = 0;
    this.pausedAt = 0;
    this.manualElapsed = 0;
  }

  private clearTimers(): void {
    if (this.pendingTimer !== null) {
      this.timers.clear(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.completionTimer !== null) {
      this.timers.clear(this.completionTimer);
      this.completionTimer = null;
    }
  }

  private scheduleNextEvent(): void {
    if (!this.scenario || this.state !== "running") return;

    const events = this.scenario.events;

    if (this.eventIndex >= events.length) {
      // All events executed — schedule completion based on duration
      this.scheduleCompletion();
      return;
    }

    const event = events[this.eventIndex];
    const eventTimeMs = event.at * 1000;
    const elapsedMs = this.elapsed();
    const delay = Math.max(0, eventTimeMs - elapsedMs);

    this.pendingTimer = this.timers.setTimeout(() => {
      this.pendingTimer = null;
      if (this.state !== "running") return;
      const index = this.eventIndex;
      const runId = this.recorder?.runId;
      try {
        const result = this.executeEvent(event);
        // An async action's rejection arrives after this tick; without the catch
        // it would surface as an unhandled rejection.
        if (result)
          void result.catch((error: unknown) => this.emitEventError(event, error, index, runId));
      } catch (error) {
        this.emitEventError(event, error, index, runId);
      }
      this.eventIndex++;
      this.eventsExecuted++;
      this.scheduleNextEvent();
    }, delay);
  }

  /** Logs and announces an action that threw, without stopping the scenario. */
  private emitEventError(
    event: ScenarioEvent,
    error: unknown,
    index: number,
    runId?: string
  ): void {
    const message = error instanceof Error ? error.message : String(error);
    log.error(`Scenario action ${event.action.type} at ${event.at}s failed: ${message}`);
    this.recorder?.addError(runId, { at: event.at, action: event.action.type, error: message });
    this.emit("scenario:event-error", {
      index,
      at: event.at,
      action: event.action.type,
      error: message,
    });
  }

  private scheduleCompletion(): void {
    if (!this.scenario) return;

    const durationMs = this.scenario.duration * 1000;
    const elapsedMs = this.elapsed();
    const remaining = durationMs - elapsedMs;

    if (remaining <= 0) {
      this.handleCompleted();
    } else {
      this.completionTimer = this.timers.setTimeout(() => {
        this.completionTimer = null;
        if (this.state === "running") {
          this.handleCompleted();
        }
      }, remaining);
    }
  }

  private handleCompleted(): void {
    const name = this.scenario?.name ?? "";
    const executed = this.eventsExecuted;
    const elapsedMs = this.elapsed();

    const run = this.finishRun("completed");
    this.clearTimers();
    // The run is over, so nothing owns its conditions any more. Its weather
    // override is deliberately left in place, as before.
    this.clearScenarioConditions();
    this.state = "idle";

    this.emit("scenario:completed", {
      name,
      eventsExecuted: executed,
      elapsed: elapsedMs / 1000,
      ...(run ? { run } : {}),
      ...this.end(),
    });
  }

  /**
   * Runs one event's action.
   *
   * Returns a promise for the async actions so the manual (headless) path can
   * await them; the timer path deliberately does not — a wall-clock scenario
   * must not let a slow pathfind delay the next event's `setTimeout`.
   */
  private executeEvent(event: ScenarioEvent): Promise<void> | void {
    this.emit("scenario:event", {
      index: this.eventIndex,
      at: event.at,
      action: event.action,
    });

    const action = event.action;

    switch (action.type) {
      case "spawn_vehicles":
        this.handleSpawnVehicles(action);
        break;
      case "create_incident":
        this.handleCreateIncident(action);
        break;
      case "dispatch":
        return this.handleDispatch(action);
      case "set_traffic_profile":
        this.handleSetTrafficProfile(action);
        break;
      case "clear_incidents":
        this.handleClearIncidents(action);
        break;
      case "set_options":
        this.handleSetOptions(action);
        break;
      case "create_job":
        return this.handleCreateJob(action);
      case "set_weather":
        this.handleSetWeather(action);
        break;
      case "add_condition":
        this.handleAddCondition(action);
        break;
      case "remove_condition":
        this.handleRemoveCondition(action);
        break;
      case "relocate_vehicle":
        this.handleRelocateVehicle(action);
        break;
    }
  }

  // ─── Action handlers ──────────────────────────────────────────────

  private handleSpawnVehicles(action: SpawnVehiclesAction): void {
    const { vehicleTypes } = action;

    if (vehicleTypes && Object.keys(vehicleTypes).length > 0) {
      // Spawn vehicles by type distribution
      let idx = this.nextSpawnIndex();
      for (const [type, count] of Object.entries(vehicleTypes)) {
        for (let i = 0; i < (count as number); i++) {
          this.spawnOne(idx, type as VehicleType, action.capacity);
          idx++;
        }
      }
    } else {
      // Spawn count vehicles of default type
      const first = this.nextSpawnIndex();
      for (let i = 0; i < action.count; i++) {
        this.spawnOne(first + i, "car", action.capacity);
      }
    }
  }

  private handleCreateIncident(action: CreateIncidentAction): void {
    let edgeIds = action.edgeIds;

    if (!edgeIds && action.position) {
      // Resolve position to edge IDs via nearest node
      const network = this.vehicleManager.getNetwork();
      const node = network.findNearestNode([action.position.lat, action.position.lng]);
      edgeIds = node.connections.map((edge) => edge.id);
    }

    if (!edgeIds || edgeIds.length === 0) {
      throw new Error("create_incident: no road found; set a position or edgeIds");
    }
    const position = action.position
      ? ([action.position.lat, action.position.lng] as [number, number])
      : undefined;

    this.incidentManager.createIncident(
      edgeIds,
      action.incidentType,
      action.duration * 1000,
      action.severity ?? 0.5,
      position
    );
  }

  private async handleDispatch(action: DispatchAction): Promise<void> {
    const [result] = await this.simulationController.setDirections([
      {
        id: action.vehicleId,
        lat: action.waypoints[0].lat,
        lng: action.waypoints[0].lng,
        waypoints: action.waypoints,
      },
    ]);
    // A refusal comes back as a result, not as an exception.
    if (result?.status === "error") {
      throw new Error(`dispatch: vehicle "${action.vehicleId}": ${result.error ?? "refused"}`);
    }
  }

  private handleSetTrafficProfile(action: SetTrafficProfileAction): void {
    this.simulationController.setTrafficProfile({
      name: action.name,
      timeRanges: action.timeRanges,
    });
  }

  private handleClearIncidents(action: ClearIncidentsAction): void {
    if (action.incidentIds && action.incidentIds.length > 0) {
      for (const id of action.incidentIds) {
        this.incidentManager.removeIncident(id);
      }
    } else {
      this.incidentManager.clearAll();
    }
  }

  private handleSetOptions(action: SetOptionsAction): void {
    this.vehicleManager.setOptions(action.options);
  }

  private handleSetWeather(action: SetWeatherAction): void {
    if (!this.weatherManager) {
      throw new Error(
        "Scenario contains a set_weather event but no WeatherManager is wired to the ScenarioManager"
      );
    }
    this.weatherManager.setOverride({ condition: action.condition, factor: action.factor });
    this.weatherOverridden = true;
  }

  /**
   * Scenario vehicles are numbered on their own, not after the rest of the
   * fleet: a file that spawns five and dispatches `scenario-4` must mean the
   * same on an empty map and next to vehicles that were already there.
   */
  private nextSpawnIndex(): number {
    return this.vehicleManager.getVehicles().reduce((next, { id }) => {
      const match = /^scenario-(\d+)$/.exec(id);
      return match ? Math.max(next, Number(match[1]) + 1) : next;
    }, 0);
  }

  /**
   * Spawns `scenario-<idx>` through the vehicle manager, so a matching start
   * point (position, heading and destination) applies as it does at boot.
   */
  private spawnOne(idx: number, type: VehicleType, capacity?: number): void {
    this.vehicleManager.spawnVehicle(`scenario-${idx}`, `SV${idx}`, type, (vehicleId) => {
      if (capacity !== undefined) this.vehicleManager.setCapacity(vehicleId, capacity);
      // Start movement for the new vehicle if simulation is running
      if (this.vehicleManager.isRunning()) {
        const interval = this.vehicleManager.getOptions().updateInterval;
        this.vehicleManager.startVehicleMovement(vehicleId, interval);
      }
    });
  }

  private handleAddCondition(action: AddConditionAction): void {
    this.watchConditions();
    const condition = this.vehicleManager.conditions.add(action.condition as ConditionSpec);
    this.scenarioConditions.add(condition.id);
  }

  /** Drops ids from {@link scenarioConditions} once their condition is gone. */
  private watchConditions(): void {
    if (this.watchingConditions) return;
    this.watchingConditions = true;
    this.vehicleManager.conditions.on("conditions", (list: ConditionDTO[]) => {
      if (this.scenarioConditions.size === 0) return;
      const live = new Set(list.map((c) => c.id));
      for (const id of this.scenarioConditions) {
        if (!live.has(id)) this.scenarioConditions.delete(id);
      }
    });
  }

  private handleRemoveCondition(action: RemoveConditionAction): void {
    if (!this.vehicleManager.conditions.remove(action.id)) {
      throw new Error(`remove_condition: no condition "${action.id}"`);
    }
    this.scenarioConditions.delete(action.id);
  }

  private handleRelocateVehicle(action: RelocateVehicleAction): void {
    // Relocating drops the route, which would strand the job's next stop (the
    // same rule as `POST /vehicles/:id/relocate`).
    if (this.jobManager?.isVehicleBusy(action.vehicleId)) {
      throw new Error(`relocate_vehicle: vehicle "${action.vehicleId}" is on a job`);
    }
    const fix = this.vehicleManager.relocate(action.vehicleId, {
      position: action.position,
      heading: action.heading,
      destination: action.destination,
    });
    if (!fix) throw new Error(`relocate_vehicle: vehicle "${action.vehicleId}" not found`);
  }

  /** Removes the conditions THIS scenario added (on stop / reset); others stay. */
  private clearScenarioConditions(): void {
    for (const id of this.scenarioConditions) this.vehicleManager.conditions.remove(id);
    this.scenarioConditions.clear();
  }

  /**
   * Reverts a weather override THIS scenario set (on stop / reset), so a
   * scenario's snow does not outlive it. An override set by an operator via
   * `POST /weather` while no scenario touched weather is left alone.
   */
  private clearScenarioWeather(): void {
    if (!this.weatherOverridden) return;
    this.weatherOverridden = false;
    this.weatherManager?.clearOverride();
  }

  private async handleCreateJob(action: CreateJobAction): Promise<void> {
    if (!this.jobManager) {
      throw new Error(
        "Scenario contains a create_job event but no JobManager is wired to the ScenarioManager"
      );
    }

    const jobManager = this.jobManager;
    const create = () =>
      jobManager.createJob({
        pickup: action.pickup,
        dropoff: action.dropoff,
        demand: action.demand,
        strategy: action.strategy,
        vehicleId: action.vehicleId,
        slaSeconds: action.slaSeconds,
      });
    await (this.recorder ? this.recorder.captureJobs(create) : create());
  }
}
