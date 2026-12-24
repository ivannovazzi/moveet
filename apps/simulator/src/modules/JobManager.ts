import { EventEmitter } from "events";
import { randomUUID } from "crypto";
import type {
  CreateJobRequest,
  DirectionResult,
  JobAssignmentStrategy,
  JobDTO,
  JobStatus,
  JobStop,
  JobStopRequest,
  PlannedStop,
  Position,
  RouteCompletedPayload,
  VehicleDirection,
  VehicleDTO,
  Waypoint,
  WaypointReachedPayload,
} from "@moveet/shared-types";
import { TERMINAL_JOB_STATUSES } from "@moveet/shared-types";
import { calculateDistance } from "../utils/helpers";
import { getProfile } from "../utils/vehicleProfiles";
import { config } from "../utils/config";
import logger from "../utils/logger";
import { wallTimers, type TimerHandle, type Timers } from "../utils/timers";
import { CUT_OFF_STOP, STALE_ROUTE_ERROR, SUPERSEDED_ROUTE_ERROR } from "./RouteManager";
import { cheapestInsertion } from "./dispatch/insertion";
import { demandOf, isOnBoard, sameStop, stopsOf } from "./dispatch/plan";

/**
 * The slice of `VehicleManager` this module needs. Declared structurally so
 * tests can drive the whole lifecycle with a plain EventEmitter instead of a
 * road network — assignment and status transitions are the logic worth testing,
 * and neither depends on real pathfinding.
 */
export interface JobVehicleGateway {
  /**
   * The roster at its true positions. Deliberately not `getVehicles()`, which
   * projects the device-fault layer — see {@link JobManager.pickVehicle}.
   */
  getTrueVehicles(): VehicleDTO[];
  /**
   * Whether a condition currently parks the vehicle. Optional so plain test
   * doubles need not implement it; a parked vehicle is never picked, since it
   * would hold the job without moving.
   */
  isParked?(vehicleId: string): boolean;
  /** Whether vehicles can get to a stop there. Without it, every stop is accepted. */
  canServe?(position: Position): boolean;
  /** Job demand the vehicle can carry. Default: its type's capacity. */
  capacityOf?(vehicleId: string): number;
  findAndSetWaypointRoutes(vehicleId: string, waypoints: Waypoint[]): Promise<DirectionResult>;
  estimateTo(
    vehicleId: string,
    destination: Position
  ): Promise<{ etaSeconds: number; distanceKm: number } | null>;
  on(event: "waypoint:reached", listener: (payload: WaypointReachedPayload) => void): unknown;
  on(event: "route:completed", listener: (payload: RouteCompletedPayload) => void): unknown;
  on(event: "direction", listener: (payload: VehicleDirection) => void): unknown;
}

/** A job refused at creation because no vehicle could ever get to its stops. */
export class UnreachableStopError extends Error {
  constructor(readonly reasons: string[]) {
    super(reasons.join("; "));
    this.name = "UnreachableStopError";
  }
}

/**
 * How many of the closest candidates `best_eta` actually pathfinds against.
 *
 * Each probe is a full A* call, so scoring every idle vehicle in a 1000-unit
 * fleet would put seconds of pathfinding in front of a single POST. The nearest
 * few contain the winner in all but pathological network shapes, and the
 * fallback (`nearest`) is what the probe would degrade to anyway.
 */
const MAX_ETA_PROBES = 5;

/**
 * Give up on a job after this many distinct vehicles fail to produce a route to
 * it. Without a cap a pickup in an unroutable pocket would re-queue forever,
 * burning an A* call per vehicle per sweep.
 */
const MAX_ASSIGN_ATTEMPTS = 3;

/** Cadence of the SLA / pending-queue sweep. */
const SWEEP_INTERVAL_MS = 1000;

export interface JobManagerDeps {
  /**
   * Clock and scheduling behind every job timestamp, the pickup dwell, the SLA
   * and the sweep. Pass the simulation's so a job takes as long as the vehicle
   * serving it; wall time by default.
   */
  timers?: Timers;
  /** Generates job ids. Default: random UUIDs. */
  newId?: () => string;
  /** Ms between sweeps. Default 1000. */
  sweepIntervalMs?: number;
}

/** Settings a job request can leave out. */
export interface JobDefaults {
  slaSeconds: number;
  /** Service time at a pickup that does not say. */
  pickupDwellSeconds: number;
}

/** What decides jobs whose strategy is `external`. See `dispatch/DispatchRounds`. */
export interface ExternalStrategy {
  /** A job needs a decision, or a vehicle became free for one. */
  requestRound(): void;
  /** Every job is gone. */
  reset(): void;
}

/** Where a vehicle's plan stands. */
export interface VehiclePlanView {
  stops: readonly PlannedStop[];
  /** When it leaves the stop it is serving now, simulated epoch ms. */
  serviceEndsAt?: number;
}

const REDISPATCHED = "Vehicle was re-dispatched before pickup; job re-queued";
const LOAD_LOST = "Vehicle was re-dispatched mid-trip; the load was not delivered";

/** What the detour is taken to be before any route is known, and how many km that counts for. */
const EXPECTED_DETOUR = 1.3;
const EXPECTED_DETOUR_KM = 5;

const TERMINAL = new Set<JobStatus>(TERMINAL_JOB_STATUSES);

/** Per-job bookkeeping that never goes on the wire. */
interface JobRuntime {
  /** Vehicles already tried and rejected (no route). Bounds re-assignment. */
  attempted: Set<string>;
  /** Vehicle the operator named, for `manual` jobs. */
  manualVehicleId?: string;
}

/** A route through stops: the one being driven, or one being searched. */
interface Trip {
  stops: PlannedStop[];
  /** As passed to the vehicle; its `direction` event carries the same array. */
  waypoints: Waypoint[];
}

/** What a vehicle with jobs is doing. */
interface VehiclePlan {
  vehicleId: string;
  /** Jobs it holds, in the order it was given them. */
  jobIds: Set<string>;
  /** Stops still to reach, in driving order. */
  stops: PlannedStop[];
  /** The route it is driving, and how many of its stops it has reached. */
  trip: (Trip & { reached: number }) | null;
  /** The route being searched to replace `trip`. `done` settles with its outcome applied. */
  routing: (Trip & { done: Promise<void>; displaced: boolean }) | null;
  /** The stop it is held at. */
  service: { stop: PlannedStop; endsAt: number; timer: TimerHandle } | null;
}

/** The vehicle and stops chosen for a job, or why there are none. */
interface Choice {
  vehicle: VehicleDTO | null;
  /** The vehicle's whole plan with the job in it. */
  stops?: PlannedStop[];
  rosterSize: number;
  /** Why no vehicle came back, when the reason is specific enough to say. */
  blocked?: { message: string; fatal: boolean };
}

function referenceFromId(id: string): string {
  return `JOB-${id.replace(/-/g, "").slice(0, 4).toUpperCase()}`;
}

/**
 * The trip/job dispatch lifecycle.
 *
 * A job is a pickup and a dropoff. `JobManager` chooses a vehicle for it, drives
 * that vehicle through its stops as one waypoint route, and advances the job's
 * status off the vehicle's own routing events, so the job board and the map are
 * always describing the same physical movement rather than two independent state
 * machines.
 *
 * Each vehicle with work has one plan: the ordered stops of all its jobs. Every
 * strategy ends in the same step, giving a vehicle a new list of stops, and a
 * vehicle keeps driving its old route until the new one is found.
 *
 * Emits: `job:created`, `job:updated` (every transition), `job:sla-breach`,
 * `job:deleted`, wired to the WS broadcaster in `setup/eventWiring.ts`, and
 * `reset` when every job is dropped.
 */
export class JobManager extends EventEmitter {
  private jobs = new Map<string, JobDTO>();
  private runtime = new Map<string, JobRuntime>();
  /** The single source of truth for "this unit is busy", by vehicle id. */
  private plans = new Map<string, VehiclePlan>();
  /** Jobs with an in-flight assignment, so the sweep can't double-assign. */
  private assigning = new Set<string>();
  private sweepTimer: TimerHandle | null = null;
  private readonly timers: Timers;
  private readonly newId: () => string;
  private readonly sweepIntervalMs: number;
  private strategy: { default: JobAssignmentStrategy; force?: JobAssignmentStrategy } = {
    default: "nearest",
  };
  private external: ExternalStrategy | null = null;
  private pace: () => number = () => 1;
  /** Length of the routes jobs got so far, and of straight lines between their stops. */
  private roads = { km: 0, straightKm: 0 };

  constructor(
    private vehicles: JobVehicleGateway,
    private options: JobDefaults = {
      slaSeconds: config.jobSlaSeconds,
      pickupDwellSeconds: config.jobPickupDwellSeconds,
    },
    deps: JobManagerDeps = {}
  ) {
    super();
    this.timers = deps.timers ?? wallTimers;
    this.newId = deps.newId ?? randomUUID;
    this.sweepIntervalMs = deps.sweepIntervalMs ?? SWEEP_INTERVAL_MS;
    this.vehicles.on("waypoint:reached", (payload) => this.onWaypointReached(payload));
    this.vehicles.on("route:completed", (payload) => this.onRouteCompleted(payload));
    this.vehicles.on("direction", (payload) => this.onDirection(payload));
  }

  // ─── Public API ───────────────────────────────────────────────────

  /** Installs what decides `external` jobs. Without it they are refused. */
  setExternal(external: ExternalStrategy | null): void {
    this.external = external;
  }

  get hasExternal(): boolean {
    return this.external !== null;
  }

  /**
   * `default` is for jobs that do not say; `force` overrides what a job says, so
   * one scenario can be run under several strategies. A named vehicle stays named.
   */
  setStrategy(strategy: { default?: JobAssignmentStrategy; force?: JobAssignmentStrategy }): void {
    this.strategy = { default: strategy.default ?? "nearest", force: strategy.force };
  }

  /**
   * Overrides what jobs ask for until the returned function is called.
   * @throws {Error} When there is no such dispatcher.
   */
  forceStrategy(strategy: JobAssignmentStrategy): () => void {
    this.assertStrategy(strategy);
    const before = this.strategy;
    const forced = { ...before, force: strategy };
    this.strategy = forced;
    return () => {
      if (this.strategy === forced) this.strategy = before;
    };
  }

  get isStrategyForced(): boolean {
    return this.strategy.force !== undefined;
  }

  get defaultStrategy(): JobAssignmentStrategy {
    return this.strategy.force ?? this.strategy.default;
  }

  /** What share of its cruise speed the fleet makes good, for planning ahead. */
  setPace(pace: () => number): void {
    this.pace = pace;
  }

  /** Speed plans for `vehicle` are estimated at. */
  planningKmh(vehicle: Pick<VehicleDTO, "type">): number {
    return cruiseKmh(vehicle) * this.pace();
  }

  /**
   * What to multiply a straight line by to get the length of the road. One-way
   * streets make a big difference, so it is learned from the routes found so far.
   */
  planningDetour(): number {
    const { km, straightKm } = this.roads;
    return (km + EXPECTED_DETOUR * EXPECTED_DETOUR_KM) / (straightKm + EXPECTED_DETOUR_KM);
  }

  getJobs(): JobDTO[] {
    return Array.from(this.jobs.values());
  }

  /** Whether a vehicle is currently carrying out a job. */
  isVehicleBusy(vehicleId: string): boolean {
    return this.plans.has(vehicleId);
  }

  getJob(id: string): JobDTO | undefined {
    return this.jobs.get(id);
  }

  /** The stops a vehicle still has ahead, or undefined when it has no job. */
  planOf(vehicleId: string): VehiclePlanView | undefined {
    const plan = this.plans.get(vehicleId);
    return plan && { stops: plan.stops, serviceEndsAt: plan.service?.endsAt };
  }

  /** Demand in the vehicle right now. */
  loadOf(vehicleId: string): number {
    let load = 0;
    for (const id of this.plans.get(vehicleId)?.jobIds ?? []) {
      const job = this.jobs.get(id);
      if (job && isOnBoard(job)) load += demandOf(job);
    }
    return load;
  }

  capacityOf(vehicle: Pick<VehicleDTO, "id" | "type">): number {
    return this.vehicles.capacityOf?.(vehicle.id) ?? getProfile(vehicle.type).capacity;
  }

  /** Whether a vehicle can be given stops: on the network and not parked. */
  isAvailable(vehicle: VehicleDTO): boolean {
    if (this.vehicles.isParked?.(vehicle.id)) return false;
    // [0, 0] is the simulator's "not placed on the network yet" sentinel.
    return vehicle.position[0] !== 0 || vehicle.position[1] !== 0;
  }

  /** The roster at its true positions. See {@link chooseVehicle}. */
  roster(): VehicleDTO[] {
    return this.vehicles.getTrueVehicles();
  }

  /**
   * The job a vehicle is currently holding, if any; with several, the one it
   * serves next. This is the "is this unit busy" question the REST layer asks
   * before accepting a manual assignment, and the UI asks to label a vehicle
   * with the job it is carrying.
   */
  jobForVehicleId(vehicleId: string): JobDTO | undefined {
    const job = this.jobForVehicle(vehicleId);
    return job && copyOf(job);
  }

  /**
   * Creates a job and immediately attempts to assign it.
   *
   * `job:created` is emitted before the assignment attempt so the job board
   * shows the queued row instantly; the assignment result arrives as a
   * `job:updated`. The returned DTO is post-assignment, so a REST caller sees
   * the assigned vehicle in the 201 body. An `external` job comes back pending:
   * its dispatcher is asked at the next simulation step.
   */
  async createJob(request: CreateJobRequest): Promise<JobDTO> {
    const strategy: JobAssignmentStrategy = request.vehicleId
      ? "manual"
      : (this.strategy.force ?? request.strategy ?? this.strategy.default);
    this.assertStrategy(strategy);
    const unreachable = (["pickup", "dropoff"] as const).filter(
      (kind) => this.vehicles.canServe?.([request[kind].lat, request[kind].lng]) === false
    );
    if (unreachable.length > 0) {
      throw new UnreachableStopError(unreachable.map((kind) => `${kind} ${CUT_OFF_STOP}`));
    }

    const id = this.newId();
    const createdAt = this.timers.now();
    const slaSeconds = request.slaSeconds ?? this.options.slaSeconds;

    const job: JobDTO = {
      id,
      reference: referenceFromId(id),
      status: "pending",
      pickup: stopFrom(request.pickup, createdAt, this.options.pickupDwellSeconds),
      dropoff: stopFrom(request.dropoff, createdAt, 0),
      demand: request.demand ?? 1,
      strategy,
      createdAt,
      slaSeconds,
      slaDeadline: createdAt + slaSeconds * 1000,
      slaBreached: false,
    };

    this.jobs.set(id, job);
    this.runtime.set(id, { attempted: new Set(), manualVehicleId: request.vehicleId });
    this.emit("job:created", copyOf(job));
    this.ensureSweep();

    await this.assign(id);
    return copyOf(job);
  }

  /**
   * Re-targets a job at a specific vehicle (or re-runs the search with a new
   * strategy). Only valid while the job hasn't been picked up — after that the
   * load is already on board and swapping units would be a different job.
   */
  async reassignJob(
    id: string,
    opts: { vehicleId?: string; strategy?: JobAssignmentStrategy }
  ): Promise<JobDTO> {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job ${id} not found`);
    if (isOnBoard(job)) {
      throw new Error(`Job ${job.reference} has already been picked up`);
    }
    if (TERMINAL.has(job.status)) {
      throw new Error(`Job ${job.reference} is ${job.status}`);
    }
    const strategy = opts.vehicleId ? "manual" : (opts.strategy ?? job.strategy);
    this.assertStrategy(strategy);

    const state = this.requireRuntime(id);
    const left = this.detach(job);
    state.manualVehicleId = opts.vehicleId;
    // A fresh operator decision supersedes the previous no-route history.
    state.attempted.clear();
    job.strategy = strategy;
    this.toPending(job);
    if (left) void this.drive(left);

    await this.assign(id);
    return copyOf(job);
  }

  /**
   * Cancels a job and frees its vehicle. A vehicle with nothing else to do keeps
   * driving its current route (there is nothing to un-drive), but is immediately
   * eligible for new work: the next assignment simply replaces its route. One
   * with other jobs is routed on without this one.
   */
  cancelJob(id: string): JobDTO {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job ${id} not found`);
    if (TERMINAL.has(job.status)) throw new Error(`Job ${job.reference} is already ${job.status}`);

    const left = this.close(job, "cancelled");
    if (left) void this.drive(left);
    return copyOf(job);
  }

  /** Removes a finished job from the board. Live jobs must be cancelled first. */
  deleteJob(id: string): void {
    const job = this.jobs.get(id);
    if (!job) throw new Error(`Job ${id} not found`);
    if (!TERMINAL.has(job.status)) {
      throw new Error(`Job ${job.reference} is still ${job.status}; cancel it first`);
    }
    this.jobs.delete(id);
    this.runtime.delete(id);
    this.emit("job:deleted", { id });
  }

  /**
   * Drops all job state. Called on simulation reset, where the vehicle roster
   * itself is rebuilt and every assignment is therefore stale.
   */
  reset(): void {
    for (const plan of this.plans.values()) this.endHold(plan);
    this.jobs.clear();
    this.runtime.clear();
    this.plans.clear();
    this.assigning.clear();
    this.roads = { km: 0, straightKm: 0 };
    this.stopSweep();
    this.external?.reset();
    this.emit("reset");
  }

  /** Releases the sweep timer. Safe to call when already stopped. */
  dispose(): void {
    this.stopSweep();
    for (const plan of this.plans.values()) this.endHold(plan);
  }

  // ─── Assignment ───────────────────────────────────────────────────

  private assertStrategy(strategy: JobAssignmentStrategy): void {
    if (strategy === "external" && !this.external) {
      throw new Error("No external dispatcher is configured");
    }
  }

  /** Finds a pending job a vehicle, by whatever its strategy is. */
  private async assign(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;
    if (job.strategy === "external") this.external?.requestRound();
    else await this.assignWith(id, job.strategy);
  }

  /**
   * Assigns a pending job by a built-in strategy, which need not be its own: a
   * fallback assigns `external` jobs. Settles once the vehicle's route is set.
   */
  async assignWith(id: string, strategy: JobAssignmentStrategy): Promise<void> {
    const job = this.jobs.get(id);
    if (job?.status !== "pending") return;
    if (this.assigning.has(id)) return;
    this.assigning.add(id);

    try {
      const state = this.requireRuntime(id);
      let choice = await this.chooseVehicle(job, state, strategy);
      // Several jobs are assigned at once, and choosing takes a while: another
      // one may have claimed this vehicle since. Choose again.
      while (choice.vehicle && !choice.stops && this.plans.has(choice.vehicle.id)) {
        choice = await this.chooseVehicle(job, state, strategy);
      }
      // Cancelled, reassigned or reset while choosing.
      if (this.jobs.get(id) !== job || job.status !== "pending") return;
      // Weighed against plans as they are this instant, so nothing is awaited
      // between choosing and claiming.
      if (strategy === "insertion") choice = this.chooseInsertion(job, state);

      const { vehicle } = choice;
      if (!vehicle) {
        this.reportNoVehicle(job, state, choice);
        return;
      }
      state.attempted.add(vehicle.id);
      const plan = this.attach(job, vehicle, strategy);
      plan.stops = choice.stops ?? stopsOf(job.id);
      this.publish(job);
      await this.drive(plan);
    } catch (err) {
      logger.error(`Job assignment failed for ${id}: ${err}`);
    } finally {
      this.assigning.delete(id);
    }
  }

  private reportNoVehicle(job: JobDTO, state: JobRuntime, choice: Choice): void {
    const { blocked, rosterSize } = choice;
    // A named vehicle that has left the fleet is never coming back, and the
    // manual path never grows `attempted`, so without this the job would
    // pend forever behind a unit that no longer exists.
    if (blocked?.fatal) {
      job.error = blocked.message;
      this.close(job, "failed");
      return;
    }
    // A small fleet exhausts its candidates before MAX_ASSIGN_ATTEMPTS, so
    // the give-up point is whichever comes first; otherwise a two-vehicle
    // fleet that both fail to route would retry the same pair forever.
    const attemptCap = Math.min(MAX_ASSIGN_ATTEMPTS, Math.max(1, rosterSize));
    if (state.attempted.size >= attemptCap) {
      job.error = "No vehicle could reach this pickup";
      this.close(job, "failed");
      return;
    }
    // Nothing free yet. Say so once: the sweep retries every second and
    // re-emitting the same message each time is pure noise.
    this.setPendingReason(job.id, blocked?.message ?? "Waiting for an available vehicle");
  }

  /** Says why a pending job has no vehicle, without repeating itself. */
  setPendingReason(id: string, message: string): void {
    const job = this.jobs.get(id);
    if (job?.status !== "pending" || job.error === message) return;
    job.error = message;
    this.publish(job);
  }

  /**
   * Picks a vehicle for `job`, or reports that none is currently eligible.
   *
   * `rosterSize` comes back alongside the choice because the caller needs it to
   * decide whether "no candidate" means "wait" or "give up", and re-reading the
   * roster would re-serialize every vehicle in the fleet.
   */
  private async chooseVehicle(
    job: JobDTO,
    state: JobRuntime,
    strategy: JobAssignmentStrategy
  ): Promise<Choice> {
    if (strategy === "insertion") return { vehicle: null, rosterSize: 0 };
    // Scored on TRUE positions, never the device-reported ones. `getVehicles()`
    // projects the armed fault layer (frozen, teleported, stale), and dispatch
    // is the simulator's own decision — it authors the scenario rather than
    // being one of the consumers the fault layer exists to deceive. Reading the
    // projected roster here would let a spoofed device win or lose a job on a
    // position it is not at, and would split `best_eta` down the middle: its
    // proximity shortlist off the reported fix, its ETA probe (`estimateTo`)
    // off the registry's true one. The fault stays visible where it belongs, on
    // the WS feed, `GET /vehicles` and the adapter push.
    const roster = this.roster();
    const candidates = roster.filter(
      (v) => !this.plans.has(v.id) && !state.attempted.has(v.id) && this.isAvailable(v)
    );
    const rosterSize = roster.length;

    if (strategy === "manual") {
      const wanted = state.manualVehicleId;
      const picked = candidates.find((v) => v.id === wanted) ?? null;
      const inRoster = picked ?? roster.find((v) => v.id === wanted);
      if (inRoster && this.capacityOf(inRoster) < demandOf(job)) {
        const capacity = this.capacityOf(inRoster);
        const message = `${inRoster.name} carries up to ${capacity}, the job needs ${job.demand}`;
        return { vehicle: null, rosterSize, blocked: { message, fatal: true } };
      }
      if (picked || !wanted) return { vehicle: picked, rosterSize };

      // Say WHICH vehicle the job is waiting for, and distinguish "busy" (worth
      // waiting for) from "gone" (never resolving).
      if (!inRoster) {
        return {
          vehicle: null,
          rosterSize,
          blocked: { message: `Vehicle ${wanted} is no longer in the fleet`, fatal: true },
        };
      }
      if (state.attempted.has(wanted)) {
        // The operator named this unit and it could not route to the pickup.
        // There is no second candidate to fall back to under `manual`.
        return {
          vehicle: null,
          rosterSize,
          blocked: { message: `${inRoster.name} could not reach this pickup`, fatal: true },
        };
      }
      const holder = this.jobForVehicle(wanted);
      const message = holder
        ? `Waiting for ${inRoster.name} to finish ${holder.reference}`
        : `Waiting for ${inRoster.name}`;
      return { vehicle: null, rosterSize, blocked: { message, fatal: false } };
    }

    const available = candidates.filter((v) => this.capacityOf(v) >= demandOf(job));
    if (available.length === 0) {
      return { vehicle: null, rosterSize, blocked: this.tooLarge(job, roster) };
    }

    const byProximity = available
      .map((v) => ({ vehicle: v, km: calculateDistance(v.position, job.pickup.position) }))
      .sort((a, b) => a.km - b.km);

    if (strategy === "nearest") return { vehicle: byProximity[0].vehicle, rosterSize };

    // best_eta: pathfind from the closest few and take the lowest driving time,
    // so a closer unit stuck behind a closure loses to a farther one on open road.
    const probes = byProximity.slice(0, MAX_ETA_PROBES);
    const scored = await Promise.all(
      probes.map(async ({ vehicle }) => ({
        vehicle,
        estimate: await this.vehicles.estimateTo(vehicle.id, job.pickup.position),
      }))
    );
    const routable = scored.filter(
      (s): s is { vehicle: VehicleDTO; estimate: { etaSeconds: number; distanceKm: number } } =>
        s.estimate !== null
    );
    if (routable.length === 0) return { vehicle: probes[0].vehicle, rosterSize };
    routable.sort((a, b) => a.estimate.etaSeconds - b.estimate.etaSeconds);
    return { vehicle: routable[0].vehicle, rosterSize };
  }

  /** The cheapest place for the job among every vehicle's stops. */
  private chooseInsertion(job: JobDTO, state: JobRuntime): Choice {
    const roster = this.roster();
    const now = this.timers.now();
    const candidates = roster
      .filter((v) => !state.attempted.has(v.id) && this.isAvailable(v))
      .map((v) => {
        const plan = this.plans.get(v.id);
        return {
          vehicleId: v.id,
          position: v.position,
          freeAt: plan?.service?.endsAt ?? now,
          cruiseKmh: this.planningKmh(v),
          detour: this.planningDetour(),
          capacity: this.capacityOf(v),
          stops: plan?.stops ?? [],
        };
      });
    const found = cheapestInsertion(job, candidates, (id) => this.jobs.get(id), now);
    const rosterSize = roster.length;
    if (!found) return { vehicle: null, rosterSize, blocked: this.tooLarge(job, roster) };
    const vehicle = roster.find((v) => v.id === found.vehicleId) as VehicleDTO;
    return { vehicle, stops: found.stops, rosterSize };
  }

  /** Why no vehicle will do, when none could carry the job even if it were free. */
  private tooLarge(job: JobDTO, roster: VehicleDTO[]): Choice["blocked"] {
    const largest = Math.max(0, ...roster.map((v) => this.capacityOf(v)));
    if (roster.length === 0 || largest >= demandOf(job)) return undefined;
    const message = `No vehicle can carry a demand of ${job.demand} (the largest capacity is ${largest})`;
    return { message, fatal: false };
  }

  // ─── Plans ────────────────────────────────────────────────────────

  /**
   * Gives vehicles new lists of stops, as decided by `strategy`. A job moves to
   * the vehicle whose list it is in; one that is in no list any more goes back to
   * the queue. The caller has checked that every list can be carried out.
   */
  async applyPlans(
    plans: ReadonlyMap<string, PlannedStop[]>,
    strategy: JobAssignmentStrategy
  ): Promise<void> {
    const roster = new Map(this.roster().map((v) => [v.id, v]));
    const placed = new Map<string, string>();
    for (const [vehicleId, stops] of plans) {
      for (const { jobId } of stops) placed.set(jobId, vehicleId);
    }

    const changed = new Set<VehiclePlan>();
    for (const vehicleId of plans.keys()) {
      for (const jobId of [...(this.plans.get(vehicleId)?.jobIds ?? [])]) {
        const job = this.jobs.get(jobId) as JobDTO;
        if (placed.has(jobId) || isOnBoard(job)) continue;
        this.detach(job);
        this.toPending(job);
      }
    }
    for (const [jobId, vehicleId] of placed) {
      const job = this.jobs.get(jobId) as JobDTO;
      if (job.vehicleId === vehicleId) continue;
      const left = this.detach(job);
      if (left) changed.add(left);
      this.attach(job, roster.get(vehicleId) as VehicleDTO, strategy);
      this.publish(job);
    }
    for (const [vehicleId, stops] of plans) {
      const plan = this.plans.get(vehicleId);
      if (!plan || samePlan(plan, stops)) continue;
      plan.stops = [...stops];
      changed.add(plan);
    }
    await Promise.all([...changed].map((plan) => this.drive(plan)));
  }

  /** Puts the job on a vehicle. Its stops are the caller's to add. */
  private attach(job: JobDTO, vehicle: VehicleDTO, strategy: JobAssignmentStrategy): VehiclePlan {
    let plan = this.plans.get(vehicle.id);
    if (!plan) {
      plan = {
        vehicleId: vehicle.id,
        jobIds: new Set(),
        stops: [],
        trip: null,
        routing: null,
        service: null,
      };
      this.plans.set(vehicle.id, plan);
    }
    plan.jobIds.add(job.id);
    job.vehicleId = vehicle.id;
    job.vehicleName = vehicle.name;
    job.dispatchedBy = strategy;
    job.status = "assigned";
    job.assignedAt = this.timers.now();
    job.error = undefined;
    return plan;
  }

  /**
   * Takes the job off its vehicle. Returns the vehicle's plan when it has other
   * stops left to be routed to without this job's.
   */
  private detach(job: JobDTO): VehiclePlan | null {
    const plan = job.vehicleId ? this.plans.get(job.vehicleId) : undefined;
    if (!plan?.jobIds.delete(job.id)) return null;
    plan.stops = plan.stops.filter((stop) => stop.jobId !== job.id);
    if (plan.service?.stop.jobId === job.id) this.endHold(plan);
    if (plan.jobIds.size > 0) return plan.stops.length > 0 ? plan : null;
    this.plans.delete(plan.vehicleId);
    return null;
  }

  /** Back to the queue, holding no vehicle. */
  private toPending(job: JobDTO, error?: string): void {
    job.status = "pending";
    job.error = error;
    job.vehicleId = undefined;
    job.vehicleName = undefined;
    job.dispatchedBy = undefined;
    job.assignedAt = undefined;
    job.etaToPickupSeconds = undefined;
    job.etaToDropoffSeconds = undefined;
    job.routeDistanceKm = undefined;
    job.pickup.sequence = undefined;
    job.dropoff.sequence = undefined;
    this.publish(job);
    this.ensureSweep();
    if (job.strategy === "external") this.external?.requestRound();
  }

  /**
   * Ends a job. It keeps its vehicle on the record (who was carrying it) while
   * the unit is freed for new work.
   */
  private close(job: JobDTO, status: "complete" | "failed" | "cancelled"): VehiclePlan | null {
    job.status = status;
    const left = this.detach(job);
    if (status === "complete" && !job.slaBreached && this.timers.now() > job.slaDeadline) {
      job.slaBreached = true;
      this.emit("job:sla-breach", copyOf(job));
    }
    this.publish(job);
    this.maybeStopSweep();
    this.external?.requestRound();
    return left;
  }

  /**
   * Searches a route through the plan's stops and puts the vehicle on it. Until
   * it is found the vehicle carries on with the route it has. Settles once the
   * latest list of stops has been dealt with, even if that is not this one.
   */
  private drive(plan: VehiclePlan): Promise<void> {
    if (plan.stops.length === 0) return Promise.resolve();
    const stops = [...plan.stops];
    const routing = {
      stops,
      waypoints: stops.map((stop) => this.waypointFor(stop)),
      done: Promise.resolve(),
      displaced: false,
    };
    plan.routing = routing;
    routing.done = this.searchRoute(plan, routing);
    return routing.done;
  }

  private async searchRoute(
    plan: VehiclePlan,
    routing: NonNullable<VehiclePlan["routing"]>
  ): Promise<void> {
    let result: DirectionResult;
    try {
      result = await this.vehicles.findAndSetWaypointRoutes(plan.vehicleId, routing.waypoints);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      result = { vehicleId: plan.vehicleId, status: "error", error };
    }
    // Everything on it was cancelled, taken back or reset while searching.
    if (this.plans.get(plan.vehicleId) !== plan) return;
    if (plan.routing !== routing) return plan.routing?.done;
    plan.routing = null;
    if (result.status === "ok") this.underWay(plan, routing, result);
    else await this.routeFailed(plan, routing, result);
  }

  private waypointFor(stop: PlannedStop): Waypoint {
    const job = this.jobs.get(stop.jobId) as JobDTO;
    const { position, serviceSeconds, window } = job[stop.kind];
    return {
      position,
      label: `${job.reference} ${stop.kind}`,
      dwellTime: serviceSeconds ?? 0,
      ...(window?.start !== undefined ? { notBefore: window.start } : {}),
    };
  }

  /** The vehicle has its route: new jobs are under way, others may have moved in it. */
  private underWay(plan: VehiclePlan, { stops, waypoints }: Trip, result: DirectionResult): void {
    // Normally set already, by the direction event.
    if (plan.trip?.waypoints !== waypoints) plan.trip = { stops, waypoints, reached: 0 };
    const legs = result.legs ?? [];
    const vehicle = this.roster().find((v) => v.id === plan.vehicleId);
    const eta = arrivalSeconds(legs, waypoints, this.timers.now(), plan.service?.endsAt);
    const jobIds = new Set(stops.map((stop) => stop.jobId));
    let km = 0;
    const kmTo = legs.map((leg) => (km += leg.distance));

    for (const id of jobIds) {
      const job = this.jobs.get(id);
      if (!job || !plan.jobIds.has(id)) continue;
      const at = {
        pickup: stops.findIndex((stop) => sameStop(stop, { jobId: id, kind: "pickup" })),
        dropoff: stops.findIndex((stop) => sameStop(stop, { jobId: id, kind: "dropoff" })),
      };
      const moved =
        (at.pickup !== -1 && job.pickup.sequence !== at.pickup + 1) ||
        job.dropoff.sequence !== at.dropoff + 1;
      if (at.pickup !== -1) job.pickup.sequence = at.pickup + 1;
      job.dropoff.sequence = at.dropoff + 1;
      if (job.status === "assigned") {
        if (vehicle) this.learnRoads(vehicle.position, stops, legs, [at.pickup, at.dropoff]);
        const totalKm = kmTo[at.dropoff] ?? result.route?.distance ?? 0;
        job.etaToPickupSeconds = eta[at.pickup];
        job.etaToDropoffSeconds = eta[at.dropoff];
        job.routeDistanceKm = totalKm;
        job.status = "en_route";
        job.error = undefined;
      } else if (!moved) continue;
      this.publish(job);
    }
  }

  /** Compares the legs to the stops at `arrivals` with straight lines. */
  private learnRoads(
    from: Position,
    stops: readonly PlannedStop[],
    legs: NonNullable<DirectionResult["legs"]>,
    arrivals: number[]
  ): void {
    const place = (i: number) => {
      const { jobId, kind } = stops[i];
      return this.jobs.get(jobId)?.[kind].position;
    };
    for (const i of arrivals) {
      if (i === -1 || !legs[i]) continue;
      const [start, end] = [i === 0 ? from : place(i - 1), place(i)];
      if (!start || !end) continue;
      this.roads.km += legs[i].distance;
      this.roads.straightKm += calculateDistance(start, end);
    }
  }

  /** The vehicle keeps the route it had, so whatever was new to it goes back. */
  private async routeFailed(
    plan: VehiclePlan,
    routing: NonNullable<VehiclePlan["routing"]>,
    { error = "Routing failed", failedWaypoint }: DirectionResult
  ): Promise<void> {
    if (error === STALE_ROUTE_ERROR || (routing.displaced && plan.trip)) {
      this.disband(plan, error === STALE_ROUTE_ERROR ? error : REDISPATCHED);
      return;
    }
    const fresh = [...plan.jobIds]
      .map((id) => this.jobs.get(id) as JobDTO)
      .filter((job) => job.status === "assigned");
    let culprits = fresh;
    if (error === SUPERSEDED_ROUTE_ERROR) {
      // Another dispatch got in between: that says nothing about whether this
      // vehicle can reach the stops, so it stays a candidate.
      for (const job of fresh) this.requireRuntime(job.id).attempted.delete(plan.vehicleId);
    } else if (failedWaypoint !== undefined) {
      // No road to that stop, or none from the one before it.
      const blamed = [failedWaypoint, failedWaypoint - 1]
        .map((i) => fresh.find((job) => job.id === routing.stops[i]?.jobId))
        .find((job) => job !== undefined);
      if (blamed) culprits = [blamed];
    }
    // Vehicle-specific failure: put the jobs back in the queue so the sweep can
    // try a different unit (bounded by MAX_ASSIGN_ATTEMPTS).
    for (const job of culprits) {
      this.detach(job);
      this.toPending(job, error);
    }
    if (culprits.length < fresh.length) return this.drive(plan);
    const { trip } = plan;
    plan.stops = (trip?.stops.slice(trip.reached) ?? []).filter((s) => plan.jobIds.has(s.jobId));
  }

  /**
   * The vehicle is no longer driving its plan. A load on board is lost to the
   * job; everything else goes back to the queue.
   */
  private disband(plan: VehiclePlan, error = REDISPATCHED): void {
    plan.trip = null;
    plan.routing = null;
    for (const id of [...plan.jobIds]) {
      const job = this.jobs.get(id) as JobDTO;
      // Being handed over where the vehicle stands: that goes on.
      const { stop } = plan.service ?? {};
      if (stop?.jobId === id && stop.kind === "dropoff") continue;
      if (isOnBoard(job)) {
        // A failure, not a re-queue: re-running the pickup leg would collect a
        // load that has already been collected.
        job.error = LOAD_LOST;
        this.close(job, "failed");
      } else {
        this.detach(job);
        this.toPending(job, error);
      }
    }
  }

  // ─── Lifecycle driven by the vehicle's own routing events ─────────

  private onWaypointReached({ vehicleId, waypointIndex, remaining }: WaypointReachedPayload): void {
    const plan = this.plans.get(vehicleId);
    // The last stop of a trip arrives as `route:completed`.
    if (!plan?.trip || remaining === 0) return;
    const stop = plan.trip.stops[waypointIndex];
    if (!stop) return;
    plan.trip.reached = waypointIndex + 1;
    this.arrive(plan, stop);
  }

  private onRouteCompleted({ vehicleId }: RouteCompletedPayload): void {
    const plan = this.plans.get(vehicleId);
    if (!plan?.trip) return;
    const { stops, reached } = plan.trip;
    if (reached < stops.length - 1) {
      // The route finished without its earlier stops ever being reported, which
      // means something else (a manual dispatch, a scenario) replaced it.
      this.disband(plan);
      return;
    }
    plan.trip = null;
    this.arrive(plan, stops[reached]);
  }

  /** The vehicle is at a stop: hold it there until the stop is open and served. */
  private arrive(plan: VehiclePlan, stop: PlannedStop): void {
    this.finishService(plan);
    const index = plan.stops.findIndex((planned) => sameStop(planned, stop));
    // The stop of a job that was cancelled or moved while the vehicle drove on.
    if (index === -1) return;
    plan.stops.splice(index, 1);
    const job = this.jobs.get(stop.jobId) as JobDTO;
    const place = job[stop.kind];
    const now = this.timers.now();
    const opens = Math.max(now, place.window?.start ?? 0);
    const endsAt = opens + (place.serviceSeconds ?? 0) * 1000;
    place.arrivedAt = now;
    place.waitSeconds = (opens - now) / 1000;
    if (place.window?.end !== undefined) {
      place.lateSeconds = Math.max(0, now - place.window.end) / 1000;
    }
    if (stop.kind === "pickup") {
      job.status = "on_scene";
      job.pickedUpAt = now;
    }

    // RouteManager holds the vehicle for exactly the dwell and opening time we
    // gave it, and emits nothing when it releases it, so mirror them here
    // rather than inventing a second timing source.
    plan.service = {
      stop,
      endsAt,
      timer: this.timers.setTimeout(() => this.finishService(plan), endsAt - now),
    };
    if (stop.kind === "dropoff" && endsAt <= now) this.finishService(plan);
    else this.publish(job);

    // The route being searched still leads here.
    if (plan.routing && this.plans.get(plan.vehicleId) === plan) void this.drive(plan);
  }

  private finishService(plan: VehiclePlan): void {
    if (!plan.service) return;
    const { stop } = plan.service;
    this.endHold(plan);
    const job = this.jobs.get(stop.jobId);
    if (!job) return;
    const now = this.timers.now();
    job[stop.kind].departedAt = now;
    if (stop.kind === "pickup") {
      job.status = "transporting";
      this.publish(job);
      return;
    }
    job.completedAt = now;
    this.close(job, "complete");
  }

  private endHold(plan: VehiclePlan): void {
    if (plan.service) this.timers.clear(plan.service.timer);
    plan.service = null;
  }

  /**
   * A route change for a vehicle that is holding a job.
   *
   * `JobManager` recognises its own routes by the waypoints it passed; any other
   * route change means something else (an operator dispatch, a scenario, a
   * replay) has taken the unit off its jobs. Waiting for `route:completed` to
   * notice is not enough: that fires wherever the new route happens to end, which
   * for a job past its pickup would read as a delivery.
   */
  private onDirection(payload: VehicleDirection): void {
    // A reroute is the same trip on a new path; a payload with no reason is a
    // snapshot of an existing route (reset), not a change.
    if (!payload.reason || payload.reason === "reroute") return;

    const plan = this.plans.get(payload.vehicleId);
    if (!plan) return;
    const { routing, trip } = plan;
    if (routing && payload.waypoints === routing.waypoints) {
      plan.trip = { stops: routing.stops, waypoints: routing.waypoints, reached: 0 };
      return;
    }
    // Our own route is still being searched, so any route change arriving now
    // belongs to what the vehicle was doing BEFORE, typically its own random
    // destination, whose pathfind was already in flight. It is superseded by the
    // route about to be set, unless that search fails.
    if (routing) routing.displaced = true;
    else if (trip) this.disband(plan);
  }

  // ─── SLA + pending-queue sweep ────────────────────────────────────

  private ensureSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = this.timers.setInterval(() => void this.sweep(), this.sweepIntervalMs);
  }

  private stopSweep(): void {
    if (!this.sweepTimer) return;
    this.timers.clear(this.sweepTimer);
    this.sweepTimer = null;
  }

  private maybeStopSweep(): void {
    for (const job of this.jobs.values()) {
      if (!TERMINAL.has(job.status)) return;
    }
    this.stopSweep();
  }

  /**
   * Sweep body: flag SLA breaches, then retry the pending queue. `external` jobs
   * are left to the dispatcher, which is asked on its own schedule.
   *
   * Awaitable so callers (and tests) can observe the assignment attempts it
   * kicks off; the interval itself discards the promise.
   */
  async sweep(): Promise<void> {
    const now = this.timers.now();
    const assignments: Promise<void>[] = [];
    for (const job of this.jobs.values()) {
      if (TERMINAL.has(job.status)) continue;
      if (!job.slaBreached && now > job.slaDeadline) {
        job.slaBreached = true;
        this.emit("job:sla-breach", copyOf(job));
        this.publish(job);
      }
      if (job.status === "pending" && job.strategy !== "external") {
        assignments.push(this.assignWith(job.id, job.strategy));
      }
    }
    await Promise.all(assignments);
    this.maybeStopSweep();
  }

  // ─── Internals ────────────────────────────────────────────────────

  private jobForVehicle(vehicleId: string): JobDTO | undefined {
    const plan = this.plans.get(vehicleId);
    if (!plan) return undefined;
    const current = plan.service?.stop ?? plan.stops[0];
    return this.jobs.get(current?.jobId ?? [...plan.jobIds][0]);
  }

  private requireRuntime(id: string): JobRuntime {
    let state = this.runtime.get(id);
    if (!state) {
      state = { attempted: new Set() };
      this.runtime.set(id, state);
    }
    return state;
  }

  /** Emit a defensive copy so listeners can't mutate the live job. */
  private publish(job: JobDTO): void {
    this.emit("job:updated", copyOf(job));
  }
}

/** A copy sharing nothing that changes with the live job. */
function copyOf(job: JobDTO): JobDTO {
  const stop = (from: JobStop): JobStop => ({
    ...from,
    ...(from.window ? { window: { ...from.window } } : {}),
  });
  return { ...job, pickup: stop(job.pickup), dropoff: stop(job.dropoff) };
}

function stopFrom(request: JobStopRequest, createdAt: number, serviceSeconds: number): JobStop {
  const { window } = request;
  const at = (seconds?: number) =>
    seconds === undefined ? undefined : createdAt + Math.round(seconds * 1000);
  const [start, end] = [at(window?.startSeconds), at(window?.endSeconds)];
  return {
    position: [request.lat, request.lng],
    label: request.label,
    serviceSeconds: request.serviceSeconds ?? serviceSeconds,
    ...(start !== undefined || end !== undefined
      ? {
          window: {
            ...(start !== undefined ? { start } : {}),
            ...(end !== undefined ? { end } : {}),
          },
        }
      : {}),
  };
}

function samePlan(plan: VehiclePlan, stops: readonly PlannedStop[]): boolean {
  const { stops: current } = plan;
  return current.length === stops.length && current.every((stop, i) => sameStop(stop, stops[i]));
}

/**
 * Speed a vehicle's driving time is estimated at.
 *
 * Deliberately not the vehicle's instantaneous speed: a dwelling or just-spawned
 * candidate reads 0 km/h, which would price every idle unit at an infinite ETA —
 * exactly backwards, since idle units are the ones worth dispatching.
 */
export function cruiseKmh({ type }: Pick<VehicleDTO, "type">): number {
  const profile = getProfile(type);
  return (profile.minSpeed + profile.maxSpeed) / 2;
}

/**
 * Seconds from `now` until the vehicle reaches each stop: the priced legs up to
 * it, plus the service and the wait for opening hours at the stops before. A
 * vehicle in the middle of a service leaves when that ends, at `freeAt`.
 */
function arrivalSeconds(
  legs: NonNullable<DirectionResult["legs"]>,
  waypoints: readonly Waypoint[],
  now: number,
  freeAt = now
): number[] {
  let clock = Math.max(now, freeAt);
  return legs.map(({ seconds }, i) => {
    const arrival = clock + seconds * 1000;
    const { notBefore = 0, dwellTime = 0 } = waypoints[i] ?? {};
    clock = Math.max(arrival, notBefore) + dwellTime * 1000;
    return Math.round((arrival - now) / 1000);
  });
}
