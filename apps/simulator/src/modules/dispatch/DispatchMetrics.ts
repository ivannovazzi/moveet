import type { Vehicle } from "../../types";
import { cruiseKmh } from "../JobManager";
import { Odometer } from "../Odometer";

/** How a fleet's time and distance were used. Everything adds up from the start of the run. */
export interface FleetUse {
  /** Driven with something on board. */
  loadedKm: number;
  /** Driven for a job with nothing on board. */
  emptyKm: number;
  /** Driven without a job. */
  otherKm: number;
  /** Seconds vehicles had a job, summed over the fleet. */
  busySeconds: number;
  /** Seconds vehicles existed, summed over the fleet. */
  vehicleSeconds: number;
}

/** The slice of `JobManager` this reads. */
export interface FleetJobs {
  isVehicleBusy(vehicleId: string): boolean;
  loadOf(vehicleId: string): number;
  /** Set `serviceEndsAt` means the vehicle is at a stop. */
  planOf(vehicleId: string): { serviceEndsAt?: number } | undefined;
}

/**
 * What the pace is taken to be before anything was driven, and how many seconds
 * of driving that guess counts for. Half the cruise speed is what turns,
 * acceleration and traffic leave of it in a city.
 */
const EXPECTED_PACE = 0.5;
const EXPECTED_PACE_SECONDS = 600;

/**
 * Measures what dispatching costs: distance driven empty, loaded and for
 * nothing, and how much of the fleet's time had a job in it.
 *
 * Runs after the vehicles have moved, on their true positions along the road, so
 * device faults do not change the figures and a dwelling vehicle covers no
 * distance.
 */
export class DispatchMetrics {
  private use: FleetUse = noUse();
  private readonly odometer = new Odometer();
  /** Seconds on the road for jobs, and what the same distance takes at cruise speed. */
  private road = { seconds: 0, cruiseSeconds: 0 };

  constructor(private readonly jobs: FleetJobs) {}

  step(vehicles: Iterable<Vehicle>, stepMs: number): void {
    const seconds = stepMs / 1000;
    for (const vehicle of vehicles) {
      const km = this.odometer.read(vehicle, stepMs);
      this.use.vehicleSeconds += seconds;
      const busy = this.jobs.isVehicleBusy(vehicle.id);
      if (busy) this.use.busySeconds += seconds;
      if (km === null) continue;
      if (busy && this.jobs.planOf(vehicle.id)?.serviceEndsAt === undefined) {
        this.road.seconds += seconds;
        this.road.cruiseSeconds += (km / cruiseKmh(vehicle)) * 3600;
      }
      if (km === 0) continue;
      if (!busy) this.use.otherKm += km;
      else if (this.jobs.loadOf(vehicle.id) > 0) this.use.loadedKm += km;
      else this.use.emptyKm += km;
    }
  }

  /** Totals so far. */
  totals(): FleetUse {
    return { ...this.use };
  }

  /**
   * Share of its cruise speed the fleet makes good on the way to and between
   * stops, halts included. Plans made with the bare cruise speed would see
   * lateness coming too late.
   */
  pace(): number {
    const { seconds, cruiseSeconds } = this.road;
    return (
      (cruiseSeconds + EXPECTED_PACE * EXPECTED_PACE_SECONDS) / (seconds + EXPECTED_PACE_SECONDS)
    );
  }

  reset(): void {
    this.use = noUse();
    this.road = { seconds: 0, cruiseSeconds: 0 };
    this.odometer.reset();
  }
}

export function noUse(): FleetUse {
  return { loadedKm: 0, emptyKm: 0, otherKm: 0, busySeconds: 0, vehicleSeconds: 0 };
}
