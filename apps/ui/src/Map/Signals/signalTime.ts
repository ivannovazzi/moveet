/** Time constant with which the time shown closes in on the simulator's. */
const EASE_MS = 1000;
/** Further off than this, in real ms, it is another timeline and not a late message. */
const JUMP_MS = 5000;

/**
 * Simulated time for something that moves. Each clock message puts the time a
 * little ahead or behind what was expected; this one takes that up by running
 * faster or slower for a moment, and never backwards.
 */
export class SignalTime {
  private shown = Number.NaN;
  private at = 0;
  private rate = 0;

  /**
   * The time to show at `now` (real ms), when the simulator is at `target` and
   * gains `rate` ms per real one. Call it at every change of rate as well.
   */
  tick(target: number, rate: number, now: number): number {
    const passed = Math.max(0, now - this.at);
    const move = passed * this.rate;
    const behind = target - (this.shown + move);
    const pace = Math.max(1, this.rate, rate);
    if (Math.abs(behind) <= JUMP_MS * pace) {
      const pull = behind * (1 - Math.exp(-passed / EASE_MS));
      this.shown += Math.min(move + (passed * pace) / 2, Math.max(move / 2, move + pull));
    } else {
      this.shown = target;
    }
    this.at = now;
    this.rate = rate;
    return this.shown;
  }

  /** Whether it stands still: the simulation does, and there is nothing to catch up on. */
  isStill(target: number): boolean {
    return this.rate === 0 && target - this.shown < 1;
  }
}
