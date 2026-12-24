import type { JobDTO, PlannedStop } from "@moveet/shared-types";
import { TERMINAL_JOB_STATUSES } from "@moveet/shared-types";
import { demandOf, firstOverload, isOnBoard, stopsOf } from "./plan";
import type { DispatchAnswer, Rejection, RejectionCode } from "./protocol";

export interface PlanningVehicle {
  name: string;
  available: boolean;
  capacity: number;
  stops: readonly PlannedStop[];
}

/** The fleet and jobs an answer is checked against: as they are now, not as they were asked about. */
export interface PlanningState {
  vehicles: ReadonlyMap<string, PlanningVehicle>;
  jobs: ReadonlyMap<string, JobDTO>;
  /** Whether the dispatcher may move the job to another vehicle. */
  isAssignable(job: JobDTO): boolean;
  /** Stops the dispatcher was told were still ahead. */
  wasOpen(stop: PlannedStop): boolean;
}

export interface CheckedPlans {
  /** Complete new stop lists, safe to carry out. */
  plans: Map<string, PlannedStop[]>;
  /** By job id. A job is rejected once, for the first thing wrong with it. */
  rejected: Map<string, Rejection>;
}

const TERMINAL = new Set<string>(TERMINAL_JOB_STATUSES);

function isDone(job: JobDTO, kind: PlannedStop["kind"]): boolean {
  if (TERMINAL.has(job.status)) return true;
  return kind === "pickup" ? isOnBoard(job) : job.dropoff.arrivedAt !== undefined;
}

/**
 * Turns a dispatcher's answer into stop lists that can be carried out, and says
 * for every job it could not honour why.
 *
 * One bad job does not cost the others: its stops are taken out and the rest of
 * the plan stands. The exception is a plan that leaves out something the vehicle
 * is committed to, such as a load on board: there is no telling where that stop
 * should go, so the vehicle keeps the plan it has.
 *
 * Live, time passes while the dispatcher thinks. Stops served in the meantime
 * are dropped from its answer without a complaint.
 */
export function checkPlans(answer: DispatchAnswer, state: PlanningState): CheckedPlans {
  const plans = new Map<string, PlannedStop[]>();
  const rejected = new Map<string, Rejection>();
  const placed = new Map<string, string>();
  const reject = (jobId: string, code: RejectionCode, reason: string) => {
    if (!rejected.has(jobId)) rejected.set(jobId, { code, reason });
  };
  const name = (vehicleId: string) => state.vehicles.get(vehicleId)?.name ?? vehicleId;

  const proposals = new Map(answer.plans.map((plan) => [plan.vehicleId, [...plan.stops]]));
  for (const { jobId, vehicleId } of answer.assignments) {
    const stops = proposals.get(vehicleId) ?? [...(state.vehicles.get(vehicleId)?.stops ?? [])];
    if (!stops.some((stop) => stop.jobId === jobId)) stops.push(...stopsOf(jobId));
    proposals.set(vehicleId, stops);
  }

  for (const [vehicleId, proposed] of proposals) {
    const vehicle = state.vehicles.get(vehicleId);
    const isHeld = (jobId: string) => state.jobs.get(jobId)?.vehicleId === vehicleId;
    if (!vehicle?.available) {
      for (const { jobId } of proposed) {
        if (!vehicle) reject(jobId, "unknown_vehicle", `there is no vehicle ${vehicleId}`);
        else if (!isHeld(jobId)) {
          reject(jobId, "vehicle_unavailable", `${vehicle.name} cannot take jobs now`);
        }
      }
      continue;
    }

    let stops = proposed.filter((stop) => {
      const job = state.jobs.get(stop.jobId);
      return !job || !isDone(job, stop.kind) || !state.wasOpen(stop);
    });
    for (const jobId of new Set(stops.map((stop) => stop.jobId))) {
      const own = stops.filter((stop) => stop.jobId === jobId);
      const elsewhere = placed.get(jobId);
      const problem: [RejectionCode, string] | null =
        elsewhere !== undefined
          ? ["assigned_twice", `it was already given to ${name(elsewhere)}`]
          : problemWith(jobId, own, vehicleId, state, name);
      if (!problem) continue;
      reject(jobId, ...problem);
      stops = stops.filter((stop) => stop.jobId !== jobId);
    }

    const demand = (jobId: string) => demandOf(state.jobs.get(jobId) as JobDTO);
    let overload = firstOverload(stops, demand, vehicle.capacity);
    while (overload !== -1) {
      const { jobId } = stops[overload];
      const reason =
        `${vehicle.name} would carry more than its capacity of ${vehicle.capacity} ` +
        `after this pickup (the job needs ${demand(jobId)})`;
      reject(jobId, "over_capacity", reason);
      stops = stops.filter((stop) => stop.jobId !== jobId);
      overload = firstOverload(stops, demand, vehicle.capacity);
    }

    const planned = new Set(stops.map((stop) => stop.jobId));
    const forgotten = vehicle.stops
      .map((stop) => state.jobs.get(stop.jobId) as JobDTO)
      .find((job) => !planned.has(job.id) && !state.isAssignable(job));
    if (forgotten) {
      const why = isOnBoard(forgotten) ? "is on board" : "was assigned by someone else";
      const reason = `the plan for ${vehicle.name} leaves out ${forgotten.reference}, which ${why}`;
      reject(forgotten.id, "incomplete_plan", reason);
      for (const jobId of planned) if (!isHeld(jobId)) reject(jobId, "incomplete_plan", reason);
      continue;
    }
    for (const jobId of planned) placed.set(jobId, vehicleId);
    plans.set(vehicleId, stops);
  }
  return { plans, rejected };
}

/** What is wrong with one job's stops in a vehicle's plan, if anything. */
function problemWith(
  jobId: string,
  own: PlannedStop[],
  vehicleId: string,
  state: PlanningState,
  name: (vehicleId: string) => string
): [RejectionCode, string] | null {
  const job = state.jobs.get(jobId);
  if (!job) return ["unknown_job", `there is no job ${jobId}`];
  if (TERMINAL.has(job.status)) return ["job_closed", `it is already ${job.status}`];
  const pickups = own.filter((stop) => stop.kind === "pickup").length;
  const dropoffs = own.length - pickups;
  const isHeld = job.vehicleId === vehicleId;
  if (isOnBoard(job)) {
    if (!isHeld) return ["already_picked_up", `it is on board ${name(job.vehicleId ?? "")}`];
    if (pickups > 0) return ["already_picked_up", "its pickup is done"];
  } else if (!isHeld && !state.isAssignable(job)) {
    return ["not_assignable", "it is not this dispatcher's to move"];
  } else if (pickups === 0) {
    return ["missing_pickup", "the plan has its dropoff but not its pickup"];
  }
  if (dropoffs === 0) return ["missing_dropoff", "the plan has its pickup but not its dropoff"];
  if (pickups > 1 || dropoffs > 1) return ["duplicate_stop", "the plan has one of its stops twice"];
  if (pickups === 1 && own[0].kind === "dropoff") {
    return ["dropoff_before_pickup", "the plan drops it off before picking it up"];
  }
  return null;
}
