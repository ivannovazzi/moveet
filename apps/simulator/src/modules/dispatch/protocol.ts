import { z } from "zod";

/**
 * The external dispatch protocol, version 1: what Moveet posts to an operator's
 * own dispatcher and what it accepts back. Documented in the simulator README
 * ("Bring your own dispatcher"); additive changes keep the version, anything a
 * working dispatcher could trip over raises it.
 */
export const DISPATCH_PROTOCOL_VERSION = 1;

export interface DispatchPosition {
  lat: number;
  lng: number;
}

export interface DispatchStop {
  position: DispatchPosition;
  label?: string;
  /** Simulated epoch ms. */
  window?: { start?: number; end?: number };
  serviceSeconds: number;
  /** Already served; it cannot be part of a plan any more. */
  done: boolean;
}

export interface DispatchJob {
  id: string;
  reference: string;
  status: "pending" | "assigned" | "en_route" | "on_scene" | "transporting";
  demand: number;
  /** The vehicle holding it, if any. */
  vehicleId?: string;
  /** False when it has to stay on its vehicle: picked up, or assigned by someone else. */
  assignable: boolean;
  /** Simulated epoch ms. */
  createdAt: number;
  /** When it should be delivered, simulated epoch ms. */
  deadline: number;
  pickup: DispatchStop;
  dropoff: DispatchStop;
}

export interface DispatchPlanStop {
  jobId: string;
  kind: "pickup" | "dropoff";
}

export interface DispatchVehicle {
  id: string;
  name: string;
  type: string;
  fleetId?: string;
  position: DispatchPosition;
  /**
   * Speed on the road to estimate its driving time at: its cruise speed, scaled by what the
   * fleet has really made good on the roads so far.
   */
  speedKmh: number;
  capacity: number;
  /** Demand on board. */
  load: number;
  /** False while it is parked or not on the map; it cannot be given stops then. */
  available: boolean;
  /** When it leaves the stop it is serving, simulated epoch ms. */
  busyUntil?: number;
  /** Stops it still has ahead, in order. */
  stops: DispatchPlanStop[];
}

export interface DispatchSnapshot {
  version: typeof DISPATCH_PROTOCOL_VERSION;
  /** `round-1`, `round-2`, ... within a run. */
  requestId: string;
  /** Simulated time. */
  time: string;
  /** The same as epoch ms, like every other time here. */
  timeMs: number;
  /**
   * What to multiply a straight line by to get the length of the road, learned
   * from the routes found so far.
   */
  detourFactor: number;
  jobs: DispatchJob[];
  vehicles: DispatchVehicle[];
}

const planStopSchema = z.object({
  jobId: z.string().min(1),
  kind: z.enum(["pickup", "dropoff"]),
});

export const dispatchAnswerSchema = z.object({
  version: z.literal(DISPATCH_PROTOCOL_VERSION),
  /** A vehicle's complete list of stops from now on. Vehicles left out keep theirs. */
  plans: z
    .array(z.object({ vehicleId: z.string().min(1), stops: z.array(planStopSchema).max(1000) }))
    .default([])
    .refine((plans) => new Set(plans.map((p) => p.vehicleId)).size === plans.length, {
      message: "a vehicle may have one plan only",
    }),
  /** Shorthand: adds a job's pickup and dropoff after everything the vehicle already has. */
  assignments: z
    .array(z.object({ jobId: z.string().min(1), vehicleId: z.string().min(1) }))
    .default([]),
  /** Why a job was left waiting; shown on the job. */
  unassigned: z
    .array(z.object({ jobId: z.string().min(1), reason: z.string().max(200).optional() }))
    .default([]),
});

export type DispatchAnswer = z.infer<typeof dispatchAnswerSchema>;

/** Why a job's part of an answer was not carried out. */
export type RejectionCode =
  | "unknown_vehicle"
  | "vehicle_unavailable"
  | "unknown_job"
  | "job_closed"
  | "not_assignable"
  | "already_picked_up"
  | "assigned_twice"
  | "duplicate_stop"
  | "missing_pickup"
  | "missing_dropoff"
  | "dropoff_before_pickup"
  | "over_capacity"
  | "incomplete_plan"
  | "unroutable";

export interface Rejection {
  code: RejectionCode;
  reason: string;
}
