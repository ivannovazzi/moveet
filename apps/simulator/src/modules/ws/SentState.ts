/**
 * What a client has already been told, indexed by vehicle handle.
 *
 * Clients that receive the same bytes know the same things, so they hold one
 * instance between them; `holders` counts them. Whoever is about to change an
 * instance on behalf of only some of its holders has to `clone()` it first.
 */
export class SentState {
  /** Last position sent. NaN means "nothing yet", which no comparison matches. */
  lat = new Float64Array(0);
  lng = new Float64Array(0);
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
    const revision = new Uint32Array(capacity);
    lat.set(this.lat);
    lng.set(this.lng);
    revision.set(this.revision);
    this.lat = lat;
    this.lng = lng;
    this.revision = revision;
  }

  clone(): SentState {
    const copy = new SentState(this.epoch);
    copy.lat = this.lat.slice();
    copy.lng = this.lng.slice();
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
    for (let i = 0; i < this.lat.length; i++) {
      if (this.lat[i] !== other.lat[i] || this.lng[i] !== other.lng[i]) {
        this.lat[i] = Number.NaN;
        this.lng[i] = Number.NaN;
      }
      if (this.revision[i] !== other.revision[i]) this.revision[i] = 0;
    }
  }
}
