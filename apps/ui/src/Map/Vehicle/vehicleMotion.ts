/**
 * Where to draw each vehicle between the simulator's reports.
 *
 * Every vehicle has a track: the points it was reported at and the corners it
 * went around on the way, each with its time. A frame looks up the time being
 * shown (`PlaybackClock`) on the track. So a vehicle moves at the speed it was
 * simulated at, along the road, and rests exactly while the simulator had it
 * rest. It is never drawn ahead of what is known, which would have to be taken
 * back. Tracks are kept in typed arrays under the slots the vehicle store uses.
 */
import type { VehicleFrameTimes } from "@moveet/shared-types";
import { PlaybackClock } from "../../lib/playbackClock";
import { shouldSnapPosition, VEHICLE_INTERPOLATION } from "../../data/constants";

/** Points kept per vehicle: three reports with all the corners they can have. */
const POINTS = 32;

/** Shorter than this a leg says too little about where the vehicle points, m. */
const MIN_LEG_M = 1.5;
/** Time in which a vehicle does most of a turn, ms, and the way it needs for it at most, m. */
const TURN_MS = 120;
const TURN_M = 8;
/** Fastest a standing vehicle turns, degrees per ms, and what each m/s adds. */
const TURN_RATE = 0.27;
const TURN_RATE_PER_MPS = 0.02;
/** A vehicle not drawn for this long has no heading to turn away from. */
const TURN_GAP_MS = 250;
const TURN_REST_DEG = 0.5;

/** Reports may come out of order by this much before their clock is taken for a new one. */
const MAX_SETBACK_MS = 1000;

const METERS_PER_DEGREE = 111_320;
const RADIANS = Math.PI / 180;

const NO_CORNERS = new Float64Array(0);

/** The way from `from` to `to`, shortest side round, in degrees. */
function turnBetween(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

export class VehicleMotion {
  /** Where `locate` and `turn` leave their results: latitude, longitude, heading. */
  readonly at = new Float64Array(3);
  private readonly clock = new PlaybackClock();

  // The points, `POINTS` per slot, used as rings.
  private time = new Float64Array(0);
  private lat = new Float64Array(0);
  private lng = new Float64Array(0);
  /** Heading on the way to the point. */
  private heading = new Float32Array(0);
  private first = new Uint8Array(0);
  private count = new Uint8Array(0);

  /** Which occupant of the slot the track belongs to; 0 for none yet. */
  private generation = new Uint32Array(0);
  /** 1 while nobody reports the vehicle's moves, so that its last place is a guess. */
  private lost = new Uint8Array(0);
  private drawnHeading = new Float32Array(0);
  private turnedAt = new Float64Array(0);

  /** The step being taken in. */
  private from = 0;
  private until = 0;
  private timed: boolean | undefined;
  private started = false;
  private lastFrame = 0;
  private turning = false;
  /** Set when a vehicle was put somewhere without a move to show for it. */
  private placed = false;

  // ─── Reports ──────────────────────────────────────────────────────

  /**
   * Begin taking in a batch of reports that arrived at local time `now`.
   * Without `times`, as in a replay, the batch is timed by its arrival.
   */
  begin(times: VehicleFrameTimes | undefined, now: number): void {
    const at = times ? times.at : now;
    // Another clock, or the same one set back: old times mean nothing.
    const slack = times ? MAX_SETBACK_MS : 0;
    if (this.timed !== (times !== undefined) || at < this.until - slack) this.rebase();
    this.timed = times !== undefined;
    this.from = times
      ? times.from
      : this.started
        ? Math.min(at, Math.max(this.until, at - 2 * this.clock.interval))
        : at;
    this.started = true;
    this.until = at;
    this.clock.receive(at, this.from, now);
  }

  /**
   * Take in where a vehicle got to. `corners` holds latitude and longitude of
   * the `cornerCount` corners it went around on the way. `jumped` means that it
   * did not drive there.
   */
  report(
    slot: number,
    generation: number,
    lat: number,
    lng: number,
    heading: number,
    speedKmh: number,
    jumped: boolean,
    corners: Float64Array = NO_CORNERS,
    cornerCount = 0
  ): void {
    if (!this.isKnown(slot, generation)) {
      this.place(slot, generation, lat, lng, heading);
      return;
    }
    const last = this.indexOf(slot, this.count[slot] - 1);
    const lastLat = this.lat[last];
    const lastLng = this.lng[last];
    if (lat === lastLat && lng === lastLng) return;

    const start = Math.max(this.from, this.time[last]);
    const end = Math.max(start, this.until);
    const kx = METERS_PER_DEGREE * Math.cos(lat * RADIANS);
    const direct = Math.hypot((lat - lastLat) * METERS_PER_DEGREE, (lng - lastLng) * kx);
    const elapsedMs = end - start;
    if (
      jumped ||
      (!this.timed &&
        shouldSnapPosition({ elapsedMs, distanceM: direct, speedMps: speedKmh / 3.6 }))
    ) {
      this.add(slot, end, lastLat, lastLng, this.heading[last]);
      this.add(slot, end, lat, lng, heading);
      this.clock.busyUntil = Math.max(this.clock.busyUntil, end);
      return;
    }

    // It stood where it was until the step began.
    if (this.time[last] < start) this.add(slot, start, lastLat, lastLng, this.heading[last]);
    let length = 0;
    let fromLat = lastLat;
    let fromLng = lastLng;
    for (let i = 0; i <= cornerCount; i++) {
      const toLat = i < cornerCount ? corners[i * 2] : lat;
      const toLng = i < cornerCount ? corners[i * 2 + 1] : lng;
      length += Math.hypot((toLat - fromLat) * METERS_PER_DEGREE, (toLng - fromLng) * kx);
      fromLat = toLat;
      fromLng = toLng;
    }
    let covered = 0;
    let along = this.heading[last];
    fromLat = lastLat;
    fromLng = lastLng;
    for (let i = 0; i <= cornerCount; i++) {
      const isEnd = i === cornerCount;
      const toLat = isEnd ? lat : corners[i * 2];
      const toLng = isEnd ? lng : corners[i * 2 + 1];
      const dy = (toLat - fromLat) * METERS_PER_DEGREE;
      const dx = (toLng - fromLng) * kx;
      const leg = Math.hypot(dx, dy);
      covered += leg;
      if (leg >= MIN_LEG_M) along = Math.atan2(dx, dy) / RADIANS;
      else if (isEnd) along = heading;
      const time = isEnd || length === 0 ? end : start + (elapsedMs * covered) / length;
      this.add(slot, time, toLat, toLng, along);
      fromLat = toLat;
      fromLng = toLng;
    }
    this.clock.busyUntil = Math.max(this.clock.busyUntil, end);
  }

  /**
   * Take in a vehicle from a list of the whole fleet, which says where each is
   * at some moment and not how it got there. A vehicle whose moves are reported
   * with their times is better known from those, unless it is somewhere else
   * altogether.
   */
  settle(
    slot: number,
    generation: number,
    lat: number,
    lng: number,
    heading: number,
    speedKmh: number
  ): void {
    // Left out of the reports on purpose, and it stays that way.
    if (this.timed && this.lost[slot] === 1 && this.generation[slot] === generation) return;
    if (this.timed && this.isKnown(slot, generation)) {
      const last = this.indexOf(slot, this.count[slot] - 1);
      const north = (lat - this.lat[last]) * METERS_PER_DEGREE;
      const east = (lng - this.lng[last]) * METERS_PER_DEGREE * Math.cos(lat * RADIANS);
      if (Math.hypot(north, east) > VEHICLE_INTERPOLATION.TELEPORT_MIN_FLOOR_M) {
        this.place(slot, generation, lat, lng, heading);
      }
      return;
    }
    this.report(slot, generation, lat, lng, heading, speedKmh, false);
  }

  /** The time that the reports taken in last are for. */
  get reportedAt(): number {
    return this.until;
  }

  /** The time being shown. Stands still once every vehicle is where it was last reported. */
  get shownAt(): number {
    return Math.min(this.clock.time, this.clock.busyUntil);
  }

  /** Whether reports carry the time they are for. */
  get isTimed(): boolean {
    return this.timed === true;
  }

  private isKnown(slot: number, generation: number): boolean {
    return this.generation[slot] === generation && this.lost[slot] === 0 && this.count[slot] > 0;
  }

  private place(slot: number, generation: number, lat: number, lng: number, heading: number): void {
    if (slot >= this.count.length) this.grow(slot + 1);
    this.generation[slot] = generation;
    this.lost[slot] = 0;
    this.count[slot] = 0;
    this.turnedAt[slot] = Number.NEGATIVE_INFINITY;
    this.add(slot, this.until, lat, lng, heading);
    this.placed = true;
  }

  /** The vehicle's moves are no longer reported: it is not drawn until they are. */
  lose(slot: number, generation: number): void {
    if (slot >= this.count.length) this.grow(slot + 1);
    if (this.lost[slot] === 1 && this.generation[slot] === generation) return;
    this.generation[slot] = generation;
    this.lost[slot] = 1;
    this.placed = true;
  }

  // ─── Frames ───────────────────────────────────────────────────────

  /** Move on to the frame drawn at local time `now`. Returns whether anything may differ. */
  advance(now: number): boolean {
    const moving = this.clock.time < this.clock.busyUntil;
    this.clock.advance(now);
    this.lastFrame = now;
    return moving || this.placed || this.turning;
  }

  /** Start drawing: from here on, what is still to be drawn counts anew. */
  beginDrawing(): void {
    this.placed = false;
    this.turning = false;
  }

  /** Work out where to draw the vehicle in `slot`, into `at`. False when that is not known. */
  locate(slot: number): boolean {
    if (this.lost[slot] === 1 || !this.count[slot]) return false;
    const now = this.clock.time;
    const base = slot * POINTS;
    let first = this.first[slot];
    let count = this.count[slot];
    let next = base + ((first + 1) % POINTS);
    while (count > 1 && this.time[next] <= now) {
      first = (first + 1) % POINTS;
      count--;
      next = base + ((first + 1) % POINTS);
    }
    this.first[slot] = first;
    this.count[slot] = count;
    const from = base + first;
    const start = this.time[from];
    if (count === 1 || now <= start) {
      this.at[0] = this.lat[from];
      this.at[1] = this.lng[from];
    } else {
      const t = (now - start) / (this.time[next] - start);
      this.at[0] = this.lat[from] + (this.lat[next] - this.lat[from]) * t;
      this.at[1] = this.lng[from] + (this.lng[next] - this.lng[from]) * t;
    }
    return true;
  }

  private isMoving(slot: number): boolean {
    return this.count[slot] > 1 && this.clock.time > this.time[slot * POINTS + this.first[slot]];
  }

  /** The way the vehicle just located drives, degrees. It may still be turning that way. */
  course(slot: number): number {
    return this.heading[this.indexOf(slot, this.isMoving(slot) ? 1 : 0)];
  }

  /** Work out where the vehicle just located points, into `at`. It turns, it does not flip. */
  turn(slot: number): void {
    const from = slot * POINTS + this.first[slot];
    const moving = this.isMoving(slot);
    const next = this.indexOf(slot, 1);
    const target = this.course(slot);
    const elapsed = this.lastFrame - this.turnedAt[slot];
    this.turnedAt[slot] = this.lastFrame;
    let heading = target;
    if (elapsed <= TURN_GAP_MS) {
      heading = this.drawnHeading[slot];
      const left = turnBetween(heading, target);
      if (Math.abs(left) <= TURN_REST_DEG) {
        heading = target;
      } else {
        // With the clock sped up it is through the bend in no time.
        const speed = moving ? this.legSpeed(from, next) : 0;
        let limit = TURN_RATE;
        if (Math.abs(left) > 10) limit += TURN_RATE_PER_MPS * speed;
        const turnMs = Math.min(TURN_MS, (TURN_M * 1000) / Math.max(speed, 1));
        const eased = Math.abs(left) * (1 - Math.exp(-elapsed / turnMs));
        heading += Math.sign(left) * Math.min(eased, limit * elapsed);
        this.turning = true;
      }
    }
    this.drawnHeading[slot] = heading;
    this.at[2] = heading;
  }

  // ─── Tracks ───────────────────────────────────────────────────────

  /** Speed between two points, m/s. */
  private legSpeed(from: number, to: number): number {
    const ms = this.time[to] - this.time[from];
    if (ms <= 0) return 0;
    const kx = Math.cos(this.lat[from] * RADIANS);
    const degrees = Math.hypot(this.lat[to] - this.lat[from], (this.lng[to] - this.lng[from]) * kx);
    return (degrees * METERS_PER_DEGREE * 1000) / ms;
  }

  private indexOf(slot: number, nth: number): number {
    return slot * POINTS + ((this.first[slot] + nth) % POINTS);
  }

  private add(slot: number, time: number, lat: number, lng: number, heading: number): void {
    if (this.count[slot] === POINTS) {
      // Nobody has been drawing: the oldest is of no interest any more.
      this.first[slot] = (this.first[slot] + 1) % POINTS;
      this.count[slot]--;
    }
    const at = this.indexOf(slot, this.count[slot]++);
    this.time[at] = time;
    this.lat[at] = lat;
    this.lng[at] = lng;
    this.heading[at] = heading;
  }

  /** Cut every track down to its last point, for a clock that starts over. */
  private rebase(): void {
    this.clock.reset();
    this.until = 0;
    this.started = false;
    for (let slot = 0; slot < this.count.length; slot++) {
      if (!this.count[slot]) continue;
      this.first[slot] = this.indexOf(slot, this.count[slot] - 1) % POINTS;
      this.count[slot] = 1;
      this.time[slot * POINTS + this.first[slot]] = 0;
    }
    this.placed = true;
  }

  private grow(needed: number): void {
    const slots = Math.max(256, needed, this.count.length * 2);
    const widen = <T extends Float64Array | Float32Array | Uint32Array | Uint8Array>(
      from: T,
      to: T
    ) => {
      to.set(from);
      return to;
    };
    this.time = widen(this.time, new Float64Array(slots * POINTS));
    this.lat = widen(this.lat, new Float64Array(slots * POINTS));
    this.lng = widen(this.lng, new Float64Array(slots * POINTS));
    this.heading = widen(this.heading, new Float32Array(slots * POINTS));
    this.first = widen(this.first, new Uint8Array(slots));
    this.count = widen(this.count, new Uint8Array(slots));
    this.generation = widen(this.generation, new Uint32Array(slots));
    this.lost = widen(this.lost, new Uint8Array(slots));
    this.drawnHeading = widen(this.drawnHeading, new Float32Array(slots));
    this.turnedAt = widen(this.turnedAt, new Float64Array(slots));
  }
}
