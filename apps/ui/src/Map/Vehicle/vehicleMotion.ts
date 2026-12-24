/**
 * Smooth motion between WebSocket updates.
 *
 * Vehicles arrive a few times a second and are drawn sixty times a second, so
 * each one is animated from where it was drawn to where it was last reported,
 * over the interval its own updates have been arriving at. State is kept in
 * typed arrays under the same slots the vehicle store uses.
 */
import type { vehicleStore } from "../../hooks/vehicleStore";
import { VEHICLE_INTERPOLATION, shouldSnapPosition } from "../../data/constants";

const { DEFAULT_LERP_MS, MIN_LERP_MS, MAX_T } = VEHICLE_INTERPOLATION;

/** Lerp a single value from a to b by t in [0, 1]. */
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Shortest-arc lerp for angles in degrees. */
function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > 180) diff -= 360;
  while (diff < -180) diff += 360;
  return a + diff * t;
}

/**
 * Approximate geodesic distance in meters between two (lat, lng) points using
 * the equirectangular projection. Accurate to ~0.5% at city scale — plenty for
 * a teleport threshold check, and ~3× cheaper than a full haversine.
 */
function approxDistanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLatM = (lat2 - lat1) * 111320;
  const dLngM = (lng2 - lng1) * 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.sqrt(dLatM * dLatM + dLngM * dLngM);
}

export class VehicleMotion {
  /** Where `sample` leaves its result: latitude, longitude, heading in degrees. */
  readonly at = new Float64Array(3);
  /** The time at which the last vehicle in motion comes to rest. */
  movingUntil = 0;

  private prevLat = new Float64Array(0);
  private prevLng = new Float64Array(0);
  private prevHeading = new Float64Array(0);
  private nextLat = new Float64Array(0);
  private nextLng = new Float64Array(0);
  private nextHeading = new Float64Array(0);
  private updateTime = new Float64Array(0);
  /** Per-vehicle lerp duration measured via EMA. */
  private lerpMs = new Float64Array(0);
  /** True until the first position change: snap instead of animating. */
  private isNew = new Uint8Array(0);
  /** Which occupant of the slot this state belongs to; 0 for none yet. */
  private generation = new Uint32Array(0);
  private count = 0;

  /**
   * Take in the store's current positions as the new targets. `forceSnap` makes
   * every vehicle that moved jump there. Returns whether vehicles came or went.
   */
  apply(store: typeof vehicleStore, now: number, forceSnap: boolean): boolean {
    if (store.lat.length > this.prevLat.length) this.grow(store.lat.length);
    let spawned = false;
    let count = 0;
    let movingUntil = 0;
    for (let slot = 0; slot < store.slots; slot++) {
      if (!store.infoAt(slot)) continue;
      count++;
      const lat = store.lat[slot];
      const lng = store.lng[slot];
      if (this.generation[slot] !== store.generation[slot]) {
        this.generation[slot] = store.generation[slot];
        this.snap(slot, lat, lng, store.heading[slot], now);
        this.isNew[slot] = 1;
        spawned = true;
      } else if (lat !== this.nextLat[slot] || lng !== this.nextLng[slot]) {
        this.retarget(slot, lat, lng, store.heading[slot], store.speed[slot], now, forceSnap);
      }
      movingUntil = Math.max(movingUntil, this.updateTime[slot] + this.lerpMs[slot] * MAX_T);
    }
    this.movingUntil = movingUntil;
    const changed = spawned || count !== this.count;
    this.count = count;
    return changed;
  }

  /** Work out where to draw the vehicle in `slot` right now, into `at`. */
  sample(slot: number, now: number): void {
    const t = Math.min((now - this.updateTime[slot]) / this.lerpMs[slot], MAX_T);
    this.at[0] = lerp(this.prevLat[slot], this.nextLat[slot], t);
    this.at[1] = lerp(this.prevLng[slot], this.nextLng[slot], t);
    this.at[2] = lerpAngle(this.prevHeading[slot], this.nextHeading[slot], Math.min(t, 1));
  }

  private retarget(
    slot: number,
    lat: number,
    lng: number,
    heading: number,
    speedKmh: number,
    now: number,
    forceSnap: boolean
  ): void {
    // Snap (jump) instead of animating when motion can't be continuous:
    // a teleport/reposition (bulk reset, WS resync, dispatch), a stale
    // update after a starved rAF loop (backgrounded tab, sleep/wake), or
    // a forced snap on tab refocus. Otherwise animate the delta normally.
    const elapsedMs = now - this.updateTime[slot];
    if (
      forceSnap ||
      shouldSnapPosition({
        isNew: this.isNew[slot] === 1,
        elapsedMs,
        distanceM: approxDistanceMeters(this.nextLat[slot], this.nextLng[slot], lat, lng),
        speedMps: speedKmh * (1000 / 3600),
      })
    ) {
      this.snap(slot, lat, lng, heading, now);
      return;
    }

    // Update per-vehicle lerp duration via EMA (alpha = 0.3). The gap
    // guard above snaps (and resets lerpMs) before `elapsedMs` can exceed
    // MAX_CONTINUOUS_GAP_MS, so the EMA stays bounded without a clamp.
    if (elapsedMs > MIN_LERP_MS) {
      this.lerpMs[slot] =
        this.lerpMs[slot] === DEFAULT_LERP_MS
          ? elapsedMs
          : this.lerpMs[slot] * 0.7 + elapsedMs * 0.3;
    }

    // Snap prev to wherever we currently are in the lerp (avoid jump-back)
    const t = Math.min(elapsedMs / this.lerpMs[slot], 1);
    this.prevLat[slot] = lerp(this.prevLat[slot], this.nextLat[slot], t);
    this.prevLng[slot] = lerp(this.prevLng[slot], this.nextLng[slot], t);
    this.prevHeading[slot] = lerpAngle(this.prevHeading[slot], this.nextHeading[slot], t);
    this.nextLat[slot] = lat;
    this.nextLng[slot] = lng;
    this.nextHeading[slot] = heading;
    this.updateTime[slot] = now;
  }

  /**
   * Put a vehicle somewhere without animating: a spawn, a teleport, or the end
   * of a continuity gap. Resets lerpMs so the next normal tick doesn't animate
   * using a polluted EMA.
   */
  private snap(slot: number, lat: number, lng: number, heading: number, now: number): void {
    this.prevLat[slot] = this.nextLat[slot] = lat;
    this.prevLng[slot] = this.nextLng[slot] = lng;
    this.prevHeading[slot] = this.nextHeading[slot] = heading;
    this.updateTime[slot] = now;
    this.lerpMs[slot] = DEFAULT_LERP_MS;
    this.isNew[slot] = 0;
  }

  private grow(size: number): void {
    const widen = (from: Float64Array) => {
      const to = new Float64Array(size);
      to.set(from);
      return to;
    };
    this.prevLat = widen(this.prevLat);
    this.prevLng = widen(this.prevLng);
    this.prevHeading = widen(this.prevHeading);
    this.nextLat = widen(this.nextLat);
    this.nextLng = widen(this.nextLng);
    this.nextHeading = widen(this.nextHeading);
    this.updateTime = widen(this.updateTime);
    this.lerpMs = widen(this.lerpMs);
    const isNew = new Uint8Array(size);
    isNew.set(this.isNew);
    this.isNew = isNew;
    const generation = new Uint32Array(size);
    generation.set(this.generation);
    this.generation = generation;
  }
}
