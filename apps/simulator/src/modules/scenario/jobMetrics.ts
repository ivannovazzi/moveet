import type { JobDTO } from "@moveet/shared-types";
import { TERMINAL_JOB_STATUSES } from "@moveet/shared-types";
import type { FleetUse } from "../dispatch";
import type { ScenarioFleetUse, ScenarioJobMetrics } from "./assertions";

const TERMINAL = new Set<string>(TERMINAL_JOB_STATUSES);

/**
 * The job figures a run is graded on, headless and live, from the jobs as they
 * were when it ended at simulated time `now`.
 */
export function summariseJobs(jobs: readonly JobDTO[], now: number): ScenarioJobMetrics {
  const count = (matches: (job: JobDTO) => boolean) => jobs.filter(matches).length;
  const defined = (values: Array<number | undefined>) =>
    values.filter((value): value is number => value !== undefined);
  return {
    total: jobs.length,
    complete: count((job) => job.status === "complete"),
    failed: count((job) => job.status === "failed"),
    cancelled: count((job) => job.status === "cancelled"),
    unfinished: count((job) => !TERMINAL.has(job.status)),
    slaBreached: count((job) => job.slaBreached),
    late: count(isLate),
    fallback: count(
      ({ strategy, dispatchedBy }) =>
        strategy === "external" && dispatchedBy !== undefined && dispatchedBy !== "external"
    ),
    pickupWaitSeconds: jobs.filter((job) => job.status !== "cancelled").map((j) => waited(j, now)),
    etaToPickupSeconds: defined(jobs.map((job) => job.etaToPickupSeconds)),
    etaToDropoffSeconds: defined(jobs.map((job) => job.etaToDropoffSeconds)),
    errors: [...new Set(jobs.flatMap((job) => (job.error ? [job.error] : [])))],
  };
}

function isLate({ pickup, dropoff, slaBreached }: JobDTO): boolean {
  return slaBreached || (pickup?.lateSeconds ?? 0) > 0 || (dropoff?.lateSeconds ?? 0) > 0;
}

function waited({ createdAt, pickup }: JobDTO, now: number): number {
  if (createdAt === undefined) return 0;
  const ready = Math.max(createdAt, pickup?.window?.start ?? 0);
  return Math.max(0, (pickup?.arrivedAt ?? now) - ready) / 1000;
}

/** Fleet totals as reported, with the share of its time the fleet had work. */
export function fleetUse(use: FleetUse): ScenarioFleetUse {
  const { loadedKm, emptyKm, otherKm, busySeconds, vehicleSeconds } = use;
  return {
    jobKm: loadedKm + emptyKm,
    loadedKm,
    emptyKm,
    otherKm,
    utilisation: vehicleSeconds === 0 ? 0 : busySeconds / vehicleSeconds,
  };
}

/** `sum` plus what the running totals gained between two readings. */
export function addUse(sum: FleetUse, now: FleetUse, before: FleetUse): FleetUse {
  // A counter that went down was reset, so all of it is new.
  const gained = (key: keyof FleetUse) =>
    sum[key] + (now[key] >= before[key] ? now[key] - before[key] : now[key]);
  return {
    loadedKm: gained("loadedKm"),
    emptyKm: gained("emptyKm"),
    otherKm: gained("otherKm"),
    busySeconds: gained("busySeconds"),
    vehicleSeconds: gained("vehicleSeconds"),
  };
}
