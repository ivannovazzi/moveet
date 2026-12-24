import type { SimulationClock } from "../modules/SimulationClock";
import logger from "./logger";

/** Handle returned by {@link Timers}; opaque to callers. */
export type TimerHandle = object;

/**
 * Time and scheduling as one dependency. A module that takes `Timers` instead
 * of calling `Date.now` / `setTimeout` runs on wall time or on simulated time
 * without knowing which.
 */
export interface Timers {
  /** Epoch ms on this scheduler's clock. */
  now(): number;
  setTimeout(fn: () => void, delayMs: number): TimerHandle;
  setInterval(fn: () => void, intervalMs: number): TimerHandle;
  clear(handle: TimerHandle): void;
}

/**
 * Real time. The default for modules built outside a simulation. Timers are
 * unref'd: none of them should hold the process open at shutdown.
 */
export const wallTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, delayMs) => {
    const timer = setTimeout(fn, delayMs);
    timer.unref?.();
    return timer;
  },
  setInterval: (fn, intervalMs) => {
    const timer = setInterval(fn, intervalMs);
    timer.unref?.();
    return timer;
  },
  clear: (handle) => {
    // Node's clearTimeout and clearInterval are interchangeable.
    clearTimeout(handle as NodeJS.Timeout);
  },
};

interface ScheduledTimer {
  dueAt: number;
  /** Creation order; breaks ties so equal deadlines fire in a stable order. */
  seq: number;
  fn: () => void;
  intervalMs?: number;
}

/**
 * Timers on simulated time. Nothing fires by itself: the engine calls
 * {@link runDue} once per step, after the clock has advanced, and everything
 * that came due fires there in (deadline, creation) order. `now()` is the
 * step's time, so a deadline is met at the first step at or after it.
 */
export class SimulationTimers implements Timers {
  /** Sorted by (dueAt, seq). Small: a few recurring sweeps plus one per dwelling job. */
  private queue: ScheduledTimer[] = [];
  private nextSeq = 0;

  constructor(private readonly clock: SimulationClock) {}

  now(): number {
    return this.clock.timeline();
  }

  setTimeout(fn: () => void, delayMs: number): TimerHandle {
    return this.schedule(fn, Math.max(0, delayMs));
  }

  setInterval(fn: () => void, intervalMs: number): TimerHandle {
    const period = Math.max(1, intervalMs);
    return this.schedule(fn, period, period);
  }

  clear(handle: TimerHandle): void {
    const index = this.queue.indexOf(handle as ScheduledTimer);
    if (index !== -1) this.queue.splice(index, 1);
  }

  /** Number of timers waiting. */
  get size(): number {
    return this.queue.length;
  }

  /**
   * Fires everything due by now, including what those callbacks schedule for
   * now. An interval shorter than the step fires once per step, not once per
   * period it missed.
   */
  runDue(): void {
    const now = this.now();
    while (this.queue.length > 0 && this.queue[0].dueAt <= now) {
      const timer = this.queue.shift() as ScheduledTimer;
      if (timer.intervalMs !== undefined) {
        const missed = Math.floor((now - timer.dueAt) / timer.intervalMs);
        timer.dueAt += (missed + 1) * timer.intervalMs;
        this.insert(timer);
      }
      try {
        timer.fn();
      } catch (error) {
        logger.error(`Simulation timer failed: ${error}`);
      }
    }
  }

  private schedule(fn: () => void, delayMs: number, intervalMs?: number): ScheduledTimer {
    const timer: ScheduledTimer = {
      dueAt: this.now() + delayMs,
      seq: this.nextSeq++,
      fn,
      intervalMs,
    };
    this.insert(timer);
    return timer;
  }

  private insert(timer: ScheduledTimer): void {
    let i = this.queue.length;
    while (i > 0) {
      const before = this.queue[i - 1];
      if (before.dueAt < timer.dueAt) break;
      if (before.dueAt === timer.dueAt && before.seq < timer.seq) break;
      i--;
    }
    this.queue.splice(i, 0, timer);
  }
}
