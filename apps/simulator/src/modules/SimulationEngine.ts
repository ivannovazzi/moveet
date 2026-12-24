import type { Vehicle } from "../types";
import type { SimulationClock } from "./SimulationClock";
import type { AnalyticsAccumulator } from "./AnalyticsAccumulator";
import { SimulationTimers } from "../utils/timers";
import logger from "../utils/logger";

/**
 * The longest step the engine takes, in simulated ms. Longer stretches are cut
 * into equal steps no longer than this, so following distances, turns and stops
 * are computed at the same granularity whatever the speed multiplier.
 */
export const MAX_STEP_MS = 1_000;

/**
 * After the first per-vehicle update failure is logged, repeat failures are
 * only logged every Nth occurrence so a deterministically failing vehicle
 * doesn't flood the logs on every step.
 */
export const FAILURE_LOG_SAMPLE_RATE = 100;

/** What a {@link SimulationSystem} is told about the step being run. */
export interface SimulationStep {
  /** Steps run before this one. */
  index: number;
  /** Simulated ms this step covers. */
  dtMs: number;
  /** Simulated timestamp at the end of the step (`SimulationClock.timeline`). */
  now: number;
}

/**
 * Something that takes part in every simulation step, live and headless alike:
 * the extension point for new simulated behaviour (traffic physics, dispatch
 * rounds). Work that only needs a deadline or a cadence should use
 * {@link SimulationEngine.timers} instead.
 *
 * A system must take time from the step, randomness from the simulation's
 * `SimulationRandom`, and iterate in a stable order, or seeded runs stop being
 * reproducible.
 */
export interface SimulationSystem {
  name: string;
  /** After the clock and the timers, before any vehicle moves. */
  beforeVehicles?(step: SimulationStep): void;
  /** After every vehicle has moved. */
  afterVehicles?(step: SimulationStep): void;
}

/** How a stretch of simulated time is cut into steps. */
export function splitIntoSteps(simMs: number): { count: number; stepMs: number } {
  if (simMs <= 0) return { count: 0, stepMs: 0 };
  const count = Math.ceil(simMs / MAX_STEP_MS);
  return { count, stepMs: simMs / count };
}

/**
 * The fixed-step core every run goes through. One {@link step}:
 *
 * 1. the clock advances;
 * 2. timers that came due fire (incident expiry, job sweeps, scenario events);
 * 3. systems' `beforeVehicles`;
 * 4. every vehicle moves, in roster order;
 * 5. systems' `afterVehicles`.
 *
 * It never reads the wall clock and never waits. Who calls it decides the pace:
 * `GameLoop` runs steps against real time, `Simulation.advance` as fast as it
 * can, waiting for the routes each step asked for before running the next.
 */
export class SimulationEngine {
  readonly timers: SimulationTimers;
  /** Accumulates per-vehicle stats after each move, when set. */
  analytics: AnalyticsAccumulator | null = null;

  private readonly systems: SimulationSystem[] = [];
  private stepIndex = 0;
  /** Consecutive update-failure count per vehicle, cleared on success. */
  private readonly failureCounts = new Map<string, number>();

  constructor(
    readonly clock: SimulationClock,
    private readonly moveVehicle: (vehicle: Vehicle, dtMs: number) => void
  ) {
    this.timers = new SimulationTimers(clock);
  }

  /** Adds a system, run after those already added. Returns its removal. */
  addSystem(system: SimulationSystem): () => void {
    this.systems.push(system);
    return () => {
      const index = this.systems.indexOf(system);
      if (index !== -1) this.systems.splice(index, 1);
    };
  }

  /** Steps run since the engine was created. */
  get steps(): number {
    return this.stepIndex;
  }

  /** Runs one step of `dtMs` simulated ms over `vehicles`. */
  step(dtMs: number, vehicles: Iterable<Vehicle>): void {
    this.clock.advance(dtMs);
    this.timers.runDue();
    const step: SimulationStep = { index: this.stepIndex, dtMs, now: this.clock.timeline() };
    for (const system of this.systems) system.beforeVehicles?.(step);
    for (const vehicle of vehicles) {
      this.guard(vehicle.id, () => {
        this.moveVehicle(vehicle, dtMs);
        this.analytics?.updateVehicleStats(vehicle, dtMs);
      });
    }
    for (const system of this.systems) system.afterVehicles?.(step);
    this.stepIndex++;
  }

  /** Per-vehicle error isolation: one throwing vehicle must not stop the others. */
  guard(vehicleId: string, action: () => void): void {
    try {
      action();
      if (this.failureCounts.size > 0) this.failureCounts.delete(vehicleId);
    } catch (error) {
      const count = (this.failureCounts.get(vehicleId) ?? 0) + 1;
      this.failureCounts.set(vehicleId, count);
      if (count === 1 || count % FAILURE_LOG_SAMPLE_RATE === 0) {
        logger.error(`Failed to update vehicle ${vehicleId} (failure #${count}): ${error}`);
      }
    }
  }

  /** Whether the vehicle's last update threw. */
  isFailing(vehicleId: string): boolean {
    return this.failureCounts.has(vehicleId);
  }

  /** Forgets per-vehicle state (the roster was replaced). Timers and systems stay. */
  reset(): void {
    this.failureCounts.clear();
  }
}
