/**
 * Longitudinal vehicle dynamics, in SI units (metres, m/s, m/s²).
 *
 * Car following is the Intelligent Driver Model of Treiber, Hennecke and
 * Helbing, "Congested traffic states in empirical observations and microscopic
 * simulations", Physical Review E 62 (2000), in the improved form (IIDM) of
 * Treiber and Kesting, "Traffic Flow Dynamics", Springer 2013, section 11.3.7:
 * at the desired speed it keeps the intended time gap instead of a growing one,
 * and it brakes gently when the desired speed drops below the current one.
 * Written from the published equations.
 *
 * Everything that is not another vehicle (a red light, a sharp turn, a slower
 * road ahead) is a speed to reach within a distance; {@link brakeTo} gives the
 * highest speed that still allows it at the next time step.
 */

/** How one vehicle accelerates, brakes and keeps its distance. */
export interface DriverParams {
  /** Comfortable acceleration. */
  accel: number;
  /** Comfortable deceleration. */
  decel: number;
  /** Bumper-to-bumper distance kept in a standing queue. */
  minGap: number;
  /** Time gap kept to a moving leader, s. */
  headway: number;
}

/** Exponent of the free-road term: how late acceleration fades near the desired speed. */
const FREE_ROAD_EXPONENT = 4;

/**
 * Acceleration of a vehicle at `speed` that wants `desired`, `gap` metres
 * behind the rear bumper of a leader at `leaderSpeed`. `gap` is Infinity on a
 * free road.
 */
export function idmAcceleration(
  speed: number,
  desired: number,
  gap: number,
  leaderSpeed: number,
  driver: DriverParams
): number {
  const { accel, decel } = driver;
  let free: number;
  if (speed <= desired) {
    const ratio = desired > 0 ? speed / desired : 1;
    free = accel * (1 - ratio ** FREE_ROAD_EXPONENT);
  } else {
    free = -decel * (1 - (desired / speed) ** ((FREE_ROAD_EXPONENT * accel) / decel));
  }
  if (gap === Infinity) return free;

  const approach = (speed * (speed - leaderSpeed)) / (2 * Math.sqrt(accel * decel));
  const wanted = driver.minGap + Math.max(0, speed * driver.headway + approach);
  const z = wanted / Math.max(gap, 0.01);
  if (speed > desired) return z >= 1 ? free + accel * (1 - z * z) : free;
  if (z >= 1) return accel * (1 - z * z);
  // At the desired speed the free term is 0 and the exponent grows without
  // bound; its limit is 0.
  return free > 1e-9 ? free * (1 - z ** ((2 * accel) / free)) : 0;
}

/**
 * The highest speed for the next step of `dt` seconds from which a vehicle can
 * still slow to `target` within `distance`, braking at `decel`: the solution of
 * `v dt + (v² - target²) / 2 decel = distance`. With target 0 the step itself
 * never covers more than `distance`. Not less than `target` when the point is
 * passed within the step.
 */
export function brakeTo(distance: number, target: number, decel: number, dt: number): number {
  const lost = decel * dt;
  const speed = Math.sqrt(lost * lost + target * target + 2 * decel * Math.max(0, distance)) - lost;
  return Math.max(target, speed);
}
