import type { Vehicle } from "../types";
import type { VehicleStep } from "./ws/vehicleStep";
import type { SimulationClock } from "./SimulationClock";
import type { VehicleRegistry } from "./VehicleRegistry";
import type { FleetManager } from "./FleetManager";
import type { AnalyticsAccumulator } from "./AnalyticsAccumulator";
import { SimulationEngine, splitIntoSteps } from "./SimulationEngine";
import { config } from "../utils/config";
import { serializeVehicle } from "../utils/serializer";
import { createThrottledLog } from "../utils/throttledLog";
import { MAX_RAW_CORNERS, simplifyPath, type LatLng } from "../utils/simplifyPath";
import { EventEmitter } from "events";
import logger from "../utils/logger";

export { FAILURE_LOG_SAMPLE_RATE } from "./SimulationEngine";

/**
 * Most loop intervals one tick makes up for. A tick that comes later than this
 * (the event loop stalled, the host slept) skips the rest: simulated time falls
 * behind real time instead of the fleet racing to catch up.
 */
const MAX_INTERVALS_PER_TICK = 2;

/**
 * Share of the loop interval a tick may spend simulating. The rest is left for
 * requests, WebSocket traffic and route results.
 */
const TICK_BUDGET_SHARE = 0.7;

/** Weight of the newest tick in {@link GameLoop.getAchievedMultiplier}'s average. */
const ACHIEVED_SMOOTHING = 0.2;

/**
 * Callback type for updating a vehicle each tick.
 * The facade can override this to allow test interception.
 */
export type UpdateVehicleFn = (vehicle: Vehicle, deltaMs: number) => void;

/**
 * Resolves a vehicle's live remaining-route ETA in seconds, or `undefined`
 * when it has no route. Injected rather than imported so neither the registry
 * nor the game loop takes a dependency on `RouteManager` (which already
 * depends on the registry).
 */
export type EtaProvider = (vehicle: Vehicle) => number | undefined;

/**
 * Paces the {@link SimulationEngine} against real time.
 *
 * Every loop interval it runs the simulated time that interval is worth
 * (interval x speed multiplier) as a whole number of equal steps, then emits one
 * `update` (VehicleDTO) per active vehicle, and one `step` for all of them that
 * says over what time and around which corners they got there. So the multiplier
 * changes how far vehicles move between updates, not how many updates clients
 * get.
 *
 * When the machine cannot keep up, steps are never made longer and never pile
 * up: a tick stops at its time budget and drops what is left. The simulation
 * then runs slower than asked, which {@link getAchievedMultiplier} reports.
 */
export class GameLoop extends EventEmitter {
  readonly engine: SimulationEngine;
  private activeVehicles: Set<string> = new Set();
  /** Fires the next tick. */
  private gameLoopTimer: NodeJS.Timeout | null = null;
  private gameLoopIntervalMs: number;
  /** Runs without any active vehicle; see {@link hold}. */
  private held = false;
  /** Wall time of the previous tick. */
  private lastTickAt: number = Date.now();
  /** Wall ms since the loop started that ticks have not accounted for yet. */
  private unaccountedMs = 0;
  /** The time on the evenly advancing clock the last tick was reported at. */
  private reportedAt = 0;
  /** Where each vehicle was at the last tick, and the junctions it passed since. */
  private readonly reported = new Map<string, LatLng>();
  private readonly corners = new Map<string, LatLng[]>();
  private stepping = false;
  /** Smoothed share of the asked-for simulated time that was actually run. */
  private achievedShare = 1;
  /** The multiplier {@link achievedShare} was measured at; null before the first tick. */
  private measuredAt: number | null = null;
  /** Loop intervals the last tick was late by and skipped. */
  private skippedIntervals = 0;
  private readonly warnBehind = createThrottledLog((message) => logger.warn(message), 30_000);

  /**
   * The function called to update each vehicle per step.
   * Assigned by the facade so that tests can stub it via (manager as any).updateVehicle.
   */
  public updateVehicleFn: UpdateVehicleFn;

  /**
   * Optional live-ETA source. When set, every emitted sample carries the
   * vehicle's remaining-route ETA, which is what gives the UI a moving ETA
   * without a second channel or a client-side guess.
   */
  public etaProvider: EtaProvider | null = null;

  constructor(
    private registry: VehicleRegistry,
    updateVehicleFn: UpdateVehicleFn,
    private fleetManager: FleetManager,
    private clock: SimulationClock,
    intervalMs: number = config.updateInterval
  ) {
    super();
    this.updateVehicleFn = updateVehicleFn;
    this.gameLoopIntervalMs = intervalMs;
    this.engine = new SimulationEngine(clock, (vehicle, dtMs) =>
      this.updateVehicleFn(vehicle, dtMs)
    );
  }

  /** Optional analytics accumulator. When set, stats are updated each step per vehicle. */
  get analyticsAccumulator(): AnalyticsAccumulator | null {
    return this.engine.analytics;
  }

  set analyticsAccumulator(accumulator: AnalyticsAccumulator | null) {
    this.engine.analytics = accumulator;
  }

  // ─── Game loop control ────────────────────────────────────────────

  /**
   * Starts the single game loop if not already running.
   */
  startGameLoop(intervalMs: number): void {
    this.gameLoopIntervalMs = intervalMs;
    if (this.gameLoopTimer) return;

    // Time the loop was not running does not count.
    this.lastTickAt = Date.now();
    this.unaccountedMs = 0;
    this.scheduleTick();
  }

  /**
   * Aims the next tick at when it is due, not at one interval after this one ran.
   * Timers fire a few ms late every time. Left to add up, as `setInterval` does,
   * that made one tick in every forty or so stand for two intervals, and the
   * whole fleet drive at twice its speed for half a second.
   */
  private scheduleTick(): void {
    const late = this.unaccountedMs + (Date.now() - this.lastTickAt);
    this.gameLoopTimer = setTimeout(
      () => {
        this.scheduleAfter(() => this.gameLoopTick());
      },
      Math.max(1, this.gameLoopIntervalMs - late)
    );
  }

  /** Runs a tick and arms the next one, unless the tick ended the loop or restarted it. */
  private scheduleAfter(tick: () => void): void {
    const timer = this.gameLoopTimer;
    try {
      tick();
    } finally {
      if (timer !== null && this.gameLoopTimer === timer) this.scheduleTick();
    }
  }

  /**
   * Stops the game loop.
   */
  stopGameLoop(): void {
    if (this.gameLoopTimer) {
      clearTimeout(this.gameLoopTimer);
      this.gameLoopTimer = null;
    }
  }

  /**
   * Restarts the game loop with a new interval, preserving active vehicles.
   */
  restartGameLoop(intervalMs: number): void {
    this.stopGameLoop();
    if (this.isRunning()) {
      this.startGameLoop(intervalMs);
    }
  }

  /** Keeps the loop, and with it simulated time, running with no vehicle to move. */
  hold(intervalMs: number): void {
    this.held = true;
    this.startGameLoop(intervalMs);
  }

  /** Ends {@link hold}. The loop stops unless vehicles are still active. */
  release(): void {
    this.held = false;
    if (!this.isRunning()) this.stopGameLoop();
  }

  /** One loop interval: runs the steps it is worth, then reports every active vehicle. */
  gameLoopTick(): void {
    const intervals = this.intervalsDue();
    const { timeline } = this.clock.getState();
    this.stepping = true;
    try {
      this.runSteps(intervals);
    } finally {
      this.stepping = false;
    }
    this.emitUpdates();
    this.emitStep(intervals, this.clock.getState().timeline - timeline);
  }

  /**
   * Told of every junction a vehicle drives over. Clients only get where vehicles
   * are at the end of a tick, and a straight line from there to the next tick
   * would take them through whatever stands at the corner.
   */
  passedNode(vehicleId: string, position: LatLng): void {
    if (!this.stepping) return;
    const corners = this.corners.get(vehicleId);
    if (!corners) {
      this.corners.set(vehicleId, [position]);
      return;
    }
    corners.push(position);
    // At thousands of times real speed one tick is a drive across the map.
    if (corners.length > MAX_RAW_CORNERS) {
      this.corners.set(
        vehicleId,
        corners.filter((_, i) => i % 2 === 0)
      );
    }
  }

  /** The vehicle was put somewhere else: what it drove before leads nowhere. */
  forgetPath(vehicleId: string): void {
    this.corners.delete(vehicleId);
    this.reported.delete(vehicleId);
  }

  private emitStep(intervals: number, simMs: number): void {
    const now = Date.now();
    const span = intervals * this.gameLoopIntervalMs;
    let at = this.reportedAt + span;
    // The first tick, one after a pause, or one after a stall that was skipped.
    if (Math.abs(at - now) > this.gameLoopIntervalMs) at = Math.max(now, this.reportedAt + 1);
    const paths = new Map<string, readonly LatLng[]>();
    const step: VehicleStep = {
      at,
      from: Math.max(this.reportedAt, at - span),
      simMs,
      paths,
    };
    this.reportedAt = at;
    for (const { id, position } of this.movingVehicles()) {
      const corners = this.corners.get(id);
      const from = this.reported.get(id);
      if (corners && from) {
        const path = simplifyPath(from, corners, position);
        if (path.length > 0) paths.set(id, path);
      }
      this.reported.set(id, position);
    }
    this.corners.clear();
    this.emit("step", step);
  }

  /**
   * How many loop intervals this tick stands for. Nearly always one: timers fire
   * a little early or late, and that jitter is carried over rather than turned
   * into steps of varying length.
   */
  private intervalsDue(): number {
    const now = Date.now();
    const intervalMs = this.gameLoopIntervalMs;
    this.unaccountedMs += now - this.lastTickAt;
    this.lastTickAt = now;

    const due = Math.max(1, Math.round(this.unaccountedMs / intervalMs));
    this.skippedIntervals = Math.max(0, due - MAX_INTERVALS_PER_TICK);
    if (due > MAX_INTERVALS_PER_TICK) {
      logger.warn(
        `Game loop is ${Math.round(this.unaccountedMs)}ms behind; clamping to ` +
          `${MAX_INTERVALS_PER_TICK} intervals of ${intervalMs}ms`
      );
      this.unaccountedMs = 0;
      return MAX_INTERVALS_PER_TICK;
    }
    this.unaccountedMs = Math.max(this.unaccountedMs - due * intervalMs, -intervalMs);
    return due;
  }

  private runSteps(intervals: number): void {
    const { speedMultiplier } = this.clock.getState();
    // Sized from one interval, so a late tick runs more steps, not longer ones.
    const { count, stepMs } = splitIntoSteps(this.gameLoopIntervalMs * speedMultiplier);
    const wanted = count * intervals;
    if (wanted === 0) return;

    const startedAt = performance.now();
    const budgetMs = this.gameLoopIntervalMs * TICK_BUDGET_SHARE;
    let done = 0;
    while (done < wanted) {
      this.engine.step(stepMs, this.movingVehicles());
      done++;
      if (performance.now() - startedAt >= budgetMs) break;
    }

    // Intervals skipped by a late tick were asked for too.
    const share = done / (wanted + count * this.skippedIntervals);
    // What was reached at another speed says nothing about this one.
    const weight = this.measuredAt === speedMultiplier ? ACHIEVED_SMOOTHING : 1;
    this.achievedShare += weight * (share - this.achievedShare);
    this.measuredAt = speedMultiplier;
    if (done < wanted) {
      this.warnBehind(
        `Simulation cannot keep up with ${speedMultiplier}x for ${this.activeVehicles.size} ` +
          `vehicles: ran ${done} of ${wanted} steps in ${Math.round(performance.now() - startedAt)}ms; ` +
          "simulated time is running slower than asked"
      );
    }
  }

  private *movingVehicles(): Generator<Vehicle, void> {
    for (const vehicleId of this.activeVehicles) {
      const vehicle = this.registry.get(vehicleId);
      if (vehicle) yield vehicle;
    }
  }

  private emitUpdates(): void {
    for (const vehicle of this.movingVehicles()) {
      if (this.engine.isFailing(vehicle.id)) continue;
      this.engine.guard(vehicle.id, () => {
        this.emit(
          "update",
          serializeVehicle(
            vehicle,
            this.fleetManager.getVehicleFleetId(vehicle.id),
            this.etaProvider?.(vehicle)
          )
        );
      });
    }
  }

  /**
   * The speed the simulation has actually been running at lately: the clock's
   * multiplier while the machine keeps up, less when it does not.
   */
  getAchievedMultiplier(): number {
    const { speedMultiplier } = this.clock.getState();
    const known = this.measuredAt === speedMultiplier && this.achievedShare <= 0.995;
    return known ? speedMultiplier * this.achievedShare : speedMultiplier;
  }

  // ─── Vehicle activation ───────────────────────────────────────────

  startVehicleMovement(vehicleId: string, intervalMs: number): void {
    this.activeVehicles.add(vehicleId);

    if (!this.gameLoopTimer) {
      this.startGameLoop(intervalMs);
    } else if (intervalMs !== this.gameLoopIntervalMs) {
      this.restartGameLoop(intervalMs);
    }
  }

  stopVehicleMovement(vehicleId: string): void {
    this.activeVehicles.delete(vehicleId);

    if (!this.isRunning()) {
      this.stopGameLoop();
    }
  }

  isRunning(): boolean {
    return this.held || this.activeVehicles.size > 0;
  }

  getGameLoopIntervalMs(): number {
    return this.gameLoopIntervalMs;
  }

  /**
   * Updates the tick-rate. If the loop is currently running with a different
   * interval, restarts it immediately so the change takes effect on this call
   * rather than waiting for the next vehicle activation/deactivation (which is
   * the only other path that calls restartGameLoop/startGameLoop).
   */
  setGameLoopIntervalMs(intervalMs: number): void {
    const changed = intervalMs !== this.gameLoopIntervalMs;
    this.gameLoopIntervalMs = intervalMs;
    if (changed && this.gameLoopTimer) {
      this.restartGameLoop(intervalMs);
    }
  }

  // ─── Accessors for internals (used by setOptions) ─────────────────

  getActiveVehicles(): Set<string> {
    return this.activeVehicles;
  }

  getGameLoopIntervalRef(): NodeJS.Timeout | null {
    return this.gameLoopTimer;
  }

  // ─── Reset ────────────────────────────────────────────────────────

  reset(): void {
    this.held = false;
    this.stopGameLoop();
    this.activeVehicles.clear();
    this.corners.clear();
    this.reported.clear();
    this.engine.reset();
    this.achievedShare = 1;
    this.measuredAt = null;
  }
}
