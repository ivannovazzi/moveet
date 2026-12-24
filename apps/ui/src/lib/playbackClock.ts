/**
 * When to show what the simulator reports.
 *
 * Vehicles are reported about twice a second and drawn sixty times a second, so
 * the map shows them a little in the past: late enough that the report after
 * the one being drawn has nearly always arrived, and the way between the two is
 * known. Reports carry the time they are for. Playing them back by that time,
 * not by when they happened to arrive, keeps a late one from showing.
 */

/** Reports the delay is judged by: about ten seconds' worth. */
const WINDOW = 20;
/** Spare time on top of the interval between reports, ms. */
const MIN_SPARE_MS = 80;
const MAX_SPARE_MS = 600;
/** Assumed until two reports are in. */
const DEFAULT_INTERVAL_MS = 500;
/** Playback this far off its mark is moved there; less is made up for by the way. */
const MAX_DRIFT_MS = 1500;
/** How much faster or slower than real time it may run to get there. */
const MAX_CORRECTION = 0.25;
const CORRECTION_MS = 2000;
/** Without a frame for this long nobody saw what happened meanwhile. */
const UNWATCHED_MS = 1000;

export class PlaybackClock {
  /** The reported time being shown now. */
  time = 0;
  /** The latest time at which anything reported so far is still on its way. */
  busyUntil = 0;

  /** Per report: its time minus when it arrived. */
  private offsets: number[] = [];
  private intervals: number[] = [];
  private lastAt: number | undefined;
  private lastFrame = Number.NEGATIVE_INFINITY;
  /** Usual time between two reports, ms. */
  interval = DEFAULT_INTERVAL_MS;
  /** What to add to the local time to get the time to show. */
  private lead = 0;

  /** Take note of a report that arrived at local time `now`. */
  receive(at: number, from: number, now: number): void {
    const started = this.lastAt !== undefined;
    // About a time already heard of, for vehicles that came into view since.
    // When it arrived says nothing about how long reports take.
    if (this.lastAt !== undefined && at <= this.lastAt) return;
    this.lastAt = at;
    if (at > from) push(this.intervals, at - from);
    push(this.offsets, at - now);

    const offsets = [...this.offsets].sort((a, b) => a - b);
    const intervals = [...this.intervals].sort((a, b) => a - b);
    this.interval = intervals[intervals.length >> 1] ?? DEFAULT_INTERVAL_MS;
    const earliest = offsets[offsets.length - 1];
    // One straggler in twenty may show, or a single hiccup would hold up the map.
    const latest = offsets[offsets.length > WINDOW / 2 ? 1 : 0];
    const spare = Math.min(
      MAX_SPARE_MS,
      Math.max(MIN_SPARE_MS, earliest - latest + MIN_SPARE_MS / 2)
    );
    this.lead = earliest - this.interval - spare;

    if (!started) this.time = now + this.lead;
    // Late: everything has come to rest in the meantime. It sets off from there,
    // however late it is. Nobody can tell if the time spent waiting is played again.
    if (this.time >= this.busyUntil) {
      this.time = Math.min(this.time, Math.max(from, this.busyUntil));
    }
  }

  /** Move on to the frame drawn at local time `now`. */
  advance(now: number): void {
    const elapsed = now - this.lastFrame;
    this.lastFrame = now;
    if (this.lastAt === undefined) return;
    const target = now + this.lead;
    const behind = target - this.time;
    if (elapsed > UNWATCHED_MS || Math.abs(behind) > MAX_DRIFT_MS) {
      this.time = target;
    } else if (this.time >= this.busyUntil) {
      // Nothing moves, so nothing shows a leap ahead.
      this.time = Math.max(this.time, target);
    } else {
      const correction = Math.max(
        -MAX_CORRECTION,
        Math.min(MAX_CORRECTION, behind / CORRECTION_MS)
      );
      this.time += Math.max(0, elapsed) * (1 + correction);
    }
  }

  /** Forget every report: the next ones are timed by another clock. */
  reset(): void {
    this.offsets = [];
    this.intervals = [];
    this.interval = DEFAULT_INTERVAL_MS;
    this.lastAt = undefined;
    this.busyUntil = 0;
  }
}

function push(window: number[], value: number): void {
  window.push(value);
  if (window.length > WINDOW) window.shift();
}
