import type { JobDTO, PlannedStop, Position } from "@moveet/shared-types";

/** Job statuses in which the load is in the vehicle. */
export function isOnBoard(job: Pick<JobDTO, "status">): boolean {
  return job.status === "on_scene" || job.status === "transporting";
}

export function demandOf(job: Pick<JobDTO, "demand">): number {
  return job.demand ?? 1;
}

export function sameStop(a: PlannedStop, b: PlannedStop): boolean {
  return a.jobId === b.jobId && a.kind === b.kind;
}

/** The two stops of a job nobody has picked up yet. */
export function stopsOf(jobId: string): [PlannedStop, PlannedStop] {
  return [
    { jobId, kind: "pickup" },
    { jobId, kind: "dropoff" },
  ];
}

/**
 * The first stop at which a vehicle driving `stops` in order would carry more
 * than `capacity`, or -1. A dropoff without its pickup in the list is of a load
 * already on board.
 */
export function firstOverload(
  stops: readonly PlannedStop[],
  demand: (jobId: string) => number,
  capacity: number
): number {
  const pickups = new Set(stops.filter((s) => s.kind === "pickup").map((s) => s.jobId));
  let load = 0;
  for (const stop of stops) {
    if (stop.kind === "dropoff" && !pickups.has(stop.jobId)) load += demand(stop.jobId);
  }
  for (const [i, stop] of stops.entries()) {
    load += stop.kind === "pickup" ? demand(stop.jobId) : -demand(stop.jobId);
    if (stop.kind === "pickup" && load > capacity) return i;
  }
  return -1;
}

/** Where a vehicle's plan starts from, for costing it. */
export interface PlanStart {
  position: Position;
  /** When it can leave, simulated epoch ms: later than now while it serves a stop. */
  freeAt: number;
  cruiseKmh: number;
  /** Road distance over straight-line distance. */
  detour: number;
  capacity: number;
  stops: readonly PlannedStop[];
}
