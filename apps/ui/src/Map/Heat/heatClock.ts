/**
 * Simulated time as the heat goes by it: the simulator's own while it runs, and
 * the recording's in a replay, for which the simulator's stands still.
 */
import { realDelay } from "@/lib/simulatedTime";
import type { ReplayStatus } from "@/types";

export class HeatClock {
  private last = Number.NaN;

  /**
   * Simulated ms since the last reading, 0 while everything stands still.
   *
   * Counted by how fast time runs now, not as the difference of two simulated
   * times: between two messages those are a guess, and the next message takes some
   * of it back, or a lot after a reset or a change of speed.
   */
  read(now: number, replay: ReplayStatus | undefined): number {
    const real = now - this.last;
    this.last = now;
    if (Number.isNaN(real)) return 0;
    if (replay?.mode === "replay") return replay.paused ? 0 : real * (replay.speed ?? 1);
    return real / realDelay(1);
  }

  /** Take the next reading for the first. */
  reset(): void {
    this.last = Number.NaN;
  }
}
