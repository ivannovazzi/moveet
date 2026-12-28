/** What a client can make of a vehicle's last position. */
export const Following = {
  /** It has not been told, but may show the vehicle from `GET /vehicles`. */
  Unknown: 0,
  /** It gets every move. */
  Yes: 1,
  /** Its filter leaves the vehicle out, and it knows. */
  No: 2,
} as const;

/** In `SentState.altitude`: the client has been told of none. */
export const NO_ALTITUDE = Number.NEGATIVE_INFINITY;

/**
 * What a client has already been told, indexed by vehicle handle.
 *
 * Clients that receive the same bytes know the same things, so they hold one
 * instance between them; `holders` counts them. Whoever is about to change an
 * instance on behalf of only some of its holders has to `clone()` it first.
 */
export class SentState {
  /** Last position sent. NaN means "send it again", as no comparison matches it. */
  lat = new Float64Array(0);
  lng = new Float64Array(0);
  /** Speed sent with it, km/h. */
  speed = new Float32Array(0);
  /** Lane offset sent with it, m. */
  east = new Float32Array(0);
  north = new Float32Array(0);
  /** Why it stood still, as its place in `STANDING_REASONS` plus one; 0 = not said. */
  standing = new Uint8Array(0);
  /**
   * Altitude in whole metres the client knows the vehicle by (binary clients), or
   * {@link NO_ALTITUDE}. NaN means "send it again", as no comparison matches it.
   */
  altitude = new Float64Array(0);
  /** 1 where that was the last fix of a silent device. */
  silent = new Uint8Array(0);
  /** Whether the client keeps up with the vehicle: one of {@link Following}. */
  following = new Uint8Array(0);
  /** Step time (`VehicleStep.at`) of the last batch the client had its share of. */
  at = 0;
  /** Revision of the vehicle definition last sent (binary clients); 0 = none. */
  revision = new Uint32Array(0);
  holders = 0;

  constructor(readonly epoch: number) {}

  /** Make room for handles below `size`. */
  reserve(size: number): void {
    const from = this.lat.length;
    if (size <= from) return;
    const capacity = Math.max(size, from * 2);
    const lat = new Float64Array(capacity).fill(Number.NaN, from);
    const lng = new Float64Array(capacity).fill(Number.NaN, from);
    const speed = new Float32Array(capacity);
    const east = new Float32Array(capacity);
    const north = new Float32Array(capacity);
    const standing = new Uint8Array(capacity);
    const altitude = new Float64Array(capacity).fill(NO_ALTITUDE, from);
    const silent = new Uint8Array(capacity);
    const following = new Uint8Array(capacity);
    const revision = new Uint32Array(capacity);
    lat.set(this.lat);
    lng.set(this.lng);
    speed.set(this.speed);
    east.set(this.east);
    north.set(this.north);
    standing.set(this.standing);
    altitude.set(this.altitude);
    silent.set(this.silent);
    following.set(this.following);
    revision.set(this.revision);
    this.lat = lat;
    this.lng = lng;
    this.speed = speed;
    this.east = east;
    this.north = north;
    this.standing = standing;
    this.altitude = altitude;
    this.silent = silent;
    this.following = following;
    this.revision = revision;
  }

  clone(): SentState {
    const copy = new SentState(this.epoch);
    copy.lat = this.lat.slice();
    copy.lng = this.lng.slice();
    copy.speed = this.speed.slice();
    copy.east = this.east.slice();
    copy.north = this.north.slice();
    copy.standing = this.standing.slice();
    copy.altitude = this.altitude.slice();
    copy.silent = this.silent.slice();
    copy.following = this.following.slice();
    copy.at = this.at;
    copy.revision = this.revision.slice();
    return copy;
  }

  /**
   * Keep only what `other` agrees on. Where the two differ the vehicle counts
   * as never sent, so its next update goes to the holders of both.
   */
  intersect(other: SentState): void {
    this.reserve(other.lat.length);
    other.reserve(this.lat.length);
    this.at = Math.max(this.at, other.at);
    for (let i = 0; i < this.lat.length; i++) {
      if (
        this.lat[i] !== other.lat[i] ||
        this.lng[i] !== other.lng[i] ||
        this.east[i] !== other.east[i] ||
        this.north[i] !== other.north[i] ||
        this.standing[i] !== other.standing[i] ||
        this.silent[i] !== other.silent[i]
      ) {
        this.lat[i] = Number.NaN;
        this.lng[i] = Number.NaN;
      }
      if (this.altitude[i] !== other.altitude[i]) this.altitude[i] = Number.NaN;
      if (this.following[i] !== other.following[i]) this.following[i] = Following.Unknown;
      if (this.revision[i] !== other.revision[i]) this.revision[i] = 0;
    }
  }
}
