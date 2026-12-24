import type { JobDTO, PlannedStop } from "@moveet/shared-types";
import { calculateDistance } from "../../utils/helpers";
import { demandOf, firstOverload, type PlanStart } from "./plan";

/**
 * Road distance over straight-line distance in a city street grid. Only used to
 * compare plans with each other: the real route is searched once a plan is
 * chosen.
 */
const DETOUR_FACTOR = 1.3;

/** Seconds of driving one second of lateness is worth avoiding. */
const LATENESS_WEIGHT = 10;

/**
 * Seconds of driving one second of waiting for a delivery is worth avoiding.
 * Without it every job would be appended to the one vehicle that passes by
 * while others stand idle.
 */
const COMPLETION_WEIGHT = 0.5;

/** Jobs one vehicle is given at most. Bounds the search; capacity usually ends it sooner. */
const MAX_JOBS_PER_VEHICLE = 10;

export interface InsertionCandidate extends PlanStart {
  vehicleId: string;
}

export interface Insertion {
  vehicleId: string;
  /** The vehicle's stops with the job's two among them. */
  stops: PlannedStop[];
  /** Weighted seconds the job adds to the vehicle's plan. */
  cost: number;
}

/**
 * Cheapest insertion: tries the job's pickup and dropoff at every place in every
 * vehicle's plan and returns the one that adds the least driving, lateness and
 * delay for the jobs already on it. Null when no vehicle has room.
 *
 * Deterministic: equal costs go to the first candidate, at its earliest place.
 */
export function cheapestInsertion(
  job: JobDTO,
  candidates: readonly InsertionCandidate[],
  jobOf: (jobId: string) => JobDTO | undefined,
  now: number
): Insertion | null {
  const lookup = (id: string) => (id === job.id ? job : jobOf(id));
  const demand = (id: string) => {
    const found = lookup(id);
    return found ? demandOf(found) : 0;
  };
  let best: Insertion | null = null;
  for (const candidate of candidates) {
    const { stops, capacity } = candidate;
    if (demandOf(job) > capacity) continue;
    if (stops.filter((stop) => stop.kind === "dropoff").length >= MAX_JOBS_PER_VEHICLE) continue;
    const current = planCost(candidate, stops, lookup, now);
    for (let i = 0; i <= stops.length; i++) {
      for (let j = i; j <= stops.length; j++) {
        const planned: PlannedStop[] = [
          ...stops.slice(0, i),
          { jobId: job.id, kind: "pickup" },
          ...stops.slice(i, j),
          { jobId: job.id, kind: "dropoff" },
          ...stops.slice(j),
        ];
        if (firstOverload(planned, demand, capacity) !== -1) continue;
        const cost = planCost(candidate, planned, lookup, now) - current;
        if (!best || cost < best.cost) {
          best = { vehicleId: candidate.vehicleId, stops: planned, cost };
        }
      }
    }
  }
  return best;
}

/** Weighted seconds of driving, lateness and waiting for delivery of one plan. */
function planCost(
  start: PlanStart,
  stops: readonly PlannedStop[],
  jobOf: (jobId: string) => JobDTO | undefined,
  now: number
): number {
  let time = Math.max(now, start.freeAt);
  let { position } = start;
  let driving = 0;
  let late = 0;
  let delivery = 0;
  for (const { jobId, kind } of stops) {
    const job = jobOf(jobId);
    if (!job) continue;
    const stop = job[kind];
    const km = calculateDistance(position, stop.position) * DETOUR_FACTOR;
    const seconds = (km / start.cruiseKmh) * 3600;
    driving += seconds;
    time += seconds * 1000;
    if (stop.window?.end !== undefined) late += Math.max(0, time - stop.window.end);
    time = Math.max(time, stop.window?.start ?? 0) + (stop.serviceSeconds ?? 0) * 1000;
    if (kind === "dropoff") {
      late += Math.max(0, time - job.slaDeadline);
      delivery += time - now;
    }
    position = stop.position;
  }
  return driving + (LATENESS_WEIGHT * late + COMPLETION_WEIGHT * delivery) / 1000;
}
