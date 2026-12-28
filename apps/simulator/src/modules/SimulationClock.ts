import EventEmitter from "events";

export type TimeOfDay = "morning_rush" | "midday" | "evening_rush" | "night";

export interface ClockState {
  currentTime: Date;
  speedMultiplier: number;
  hour: number;
  timeOfDay: TimeOfDay;
  /** See {@link SimulationClock.timeline}. */
  timeline: number;
}

export interface SimulationClockOptions {
  /** Hour of today the clock starts at, when no `startTime` is given. Default 7. */
  startHour?: number;
  speedMultiplier?: number;
  /**
   * Absolute start. A seeded run must pass one: the default is today's date,
   * which makes two runs on different days differ.
   */
  startTime?: Date;
  /**
   * Read hours of the day in UTC instead of the machine's time zone, so a run
   * behaves the same on every machine.
   */
  utc?: boolean;
  /**
   * Where {@link SimulationClock.timeline} starts. Defaults to the clock's own
   * start. The live server passes the wall time, so timestamps on the wire stay
   * comparable with real ones while the simulation runs at 1x.
   */
  timelineStart?: number;
}

/**
 * Simulated time, in two readings:
 *
 * - {@link now} is the CALENDAR: what the clock on the wall of the simulated
 *   world says. An operator can move it (`POST /clock`) and a reset puts it
 *   back to 07:00. Time of day (traffic, heat zones) reads this.
 * - {@link timeline} is a timestamp that only ever moves forward, by exactly
 *   the simulated time that has elapsed. Deadlines and durations (dwell, SLA,
 *   incidents, conditions, timers) are measured on this one, so jumping the
 *   calendar to rush hour does not expire every incident on the map.
 */
export class SimulationClock extends EventEmitter {
  private _currentTime: Date;
  private _speedMultiplier: number;
  private _lastHour: number;
  private readonly startTime?: Date;
  private readonly utc: boolean;
  private elapsedMs = 0;
  private timelineStart: number;
  /** Whether the timeline follows the calendar until time first advances. */
  private readonly timelineFollowsStart: boolean;

  constructor(options: SimulationClockOptions = {}) {
    super();
    this.utc = options.utc ?? false;
    this._speedMultiplier = options.speedMultiplier ?? 1;
    this.startTime = options.startTime;
    if (options.startTime) {
      this._currentTime = new Date(options.startTime);
    } else {
      // Default start: 7am (morning rush)
      this._currentTime = this.todayAt(options.startHour ?? 7);
    }
    this._lastHour = this.readHour();
    this.timelineFollowsStart = options.timelineStart === undefined;
    this.timelineStart = options.timelineStart ?? this._currentTime.getTime();
  }

  private todayAt(hour: number): Date {
    const date = new Date();
    if (this.utc) date.setUTCHours(hour, 0, 0, 0);
    else date.setHours(hour, 0, 0, 0);
    return date;
  }

  /** Advances by `deltaMs` of WALL time, scaled by the speed multiplier. */
  tick(deltaMs: number): void {
    this.advance(deltaMs * this._speedMultiplier);
  }

  /** Advances by exactly `simMs` of simulated time, whatever the multiplier. */
  advance(simMs: number): void {
    this.elapsedMs += simMs;
    this._currentTime = new Date(this._currentTime.getTime() + simMs);
    const newHour = this.readHour();
    if (newHour !== this._lastHour) {
      this._lastHour = newHour;
      this.emit("hour:changed", newHour, this.getTimeOfDay());
    }
  }

  /** The simulated calendar as epoch ms. Can jump; see {@link timeline}. */
  now(): number {
    return this._currentTime.getTime();
  }

  /**
   * Simulated timestamp (epoch ms) that never jumps: the start of the run plus
   * the simulated time elapsed. The clock-equivalent of `Date.now()` for every
   * deadline and duration. In a headless run it equals {@link now}.
   */
  timeline(): number {
    return this.timelineStart + this.elapsedMs;
  }

  /** Simulated milliseconds elapsed since the clock was created. */
  elapsed(): number {
    return this.elapsedMs;
  }

  /** Hour of the day, 0 to 23. Asked for by every vehicle in every step, so it is only stored. */
  getHour(): number {
    return this._lastHour;
  }

  private readHour(): number {
    return this.utc ? this._currentTime.getUTCHours() : this._currentTime.getHours();
  }

  getTimeOfDay(): TimeOfDay {
    const h = this.getHour();
    if (h >= 7 && h < 9) return "morning_rush";
    if (h >= 17 && h < 19) return "evening_rush";
    if (h >= 22 || h < 5) return "night";
    return "midday";
  }

  getState(): ClockState {
    return {
      currentTime: new Date(this._currentTime),
      speedMultiplier: this._speedMultiplier,
      hour: this.getHour(),
      timeOfDay: this.getTimeOfDay(),
      timeline: this.timeline(),
    };
  }

  setSpeedMultiplier(multiplier: number): void {
    if (multiplier < 0) throw new Error("Speed multiplier must be non-negative");
    this._speedMultiplier = multiplier;
  }

  setTime(time: Date): void {
    const oldHour = this._lastHour;
    this._currentTime = new Date(time);
    if (this.timelineFollowsStart && this.elapsedMs === 0) {
      this.timelineStart = this._currentTime.getTime();
    }
    this._lastHour = this.readHour();
    if (this._lastHour !== oldHour) {
      this.emit("hour:changed", this._lastHour, this.getTimeOfDay());
    }
  }

  /** Puts the calendar back to its start and the speed to 1x. The timeline carries on. */
  reset(): void {
    this._currentTime = this.startTime ? new Date(this.startTime) : this.todayAt(7);
    this._speedMultiplier = 1;
    this._lastHour = this.readHour();
  }
}
