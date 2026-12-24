import type { JobAssignmentStrategy, JobDTO, JobStop, PlannedStop } from "@moveet/shared-types";
import { TERMINAL_JOB_STATUSES } from "@moveet/shared-types";
import logger from "../../utils/logger";
import { createThrottledLog } from "../../utils/throttledLog";
import type { TimerHandle, Timers } from "../../utils/timers";
import type { ExternalStrategy, JobManager } from "../JobManager";
import { SUPERSEDED_ROUTE_ERROR } from "../RouteManager";
import { DispatchError, type DispatchFailureKind } from "./ExternalDispatcher";
import { demandOf, isOnBoard } from "./plan";
import {
  DISPATCH_PROTOCOL_VERSION,
  type DispatchAnswer,
  type DispatchJob,
  type DispatchSnapshot,
  type DispatchStop,
  type Rejection,
  type RejectionCode,
} from "./protocol";
import { checkPlans } from "./validatePlans";

/** Strategies that can stand in for the dispatcher. `none` leaves jobs waiting. */
export type FallbackStrategy = "nearest" | "best_eta" | "insertion" | "none";

/** Answers refused for one job before the fallback takes it. */
const MAX_REJECTIONS = 3;

/** Kept per run; a live server that is never reset must not collect them for ever. */
const MAX_LATENCIES = 100_000;

const TERMINAL = new Set<string>(TERMINAL_JOB_STATUSES);

export interface DispatchRoundsOptions {
  jobs: JobManager;
  timers: Timers;
  /** Asks the dispatcher; rejects with a {@link DispatchError}. */
  ask(snapshot: DispatchSnapshot, signal: AbortSignal): Promise<DispatchAnswer>;
  fallback: FallbackStrategy;
  /** Simulated ms between rounds while jobs could still be moved. */
  intervalMs: number;
}

/** What came of asking the dispatcher, since the last reset. */
export interface ExternalDispatchStats {
  /** Times it was asked. */
  rounds: number;
  /** Rounds without a usable answer, by kind. */
  failures: Partial<Record<DispatchFailureKind, number>>;
  /** Parts of answers that were refused, by reason. */
  rejections: Partial<Record<RejectionCode, number>>;
  /** Jobs the fallback strategy had to assign. */
  fallbackJobs: number;
  /** Jobs without a vehicle because the last plan for them was refused; left out when there are none. */
  refusedJobs?: number;
  /** Message of the latest failure or rejection. */
  lastError?: string;
}

/**
 * Puts `external` jobs to the operator's dispatcher, in rounds.
 *
 * A round is asked at the simulation step after a job arrives or comes back to
 * the queue, or a vehicle finishes one while others wait, and every
 * `intervalMs` as long as some job has not been picked up. One round runs at a
 * time. The simulation can wait for the answer ({@link decision}), which is what
 * keeps a headless run reproducible however long the dispatcher takes.
 */
export class DispatchRounds implements ExternalStrategy {
  private scheduled: { timer: TimerHandle; soon: boolean } | null = null;
  private asking: { answer: Promise<void>; abort: AbortController } | null = null;
  /** Something changed while a round was under way. */
  private askAgain = false;
  /** Bumped when a run ends, so a late answer about it is dropped. */
  private run = 0;
  private stats: ExternalDispatchStats = emptyStats();
  private latencies: number[] = [];
  /** Consecutive refusals per job. */
  private refusals = new Map<string, number>();
  private fallbackIds = new Set<string>();
  /** Jobs whose last plan was refused. */
  private refusedIds = new Set<string>();
  private readonly warn = createThrottledLog((message) => logger.warn(message));

  constructor(private readonly options: DispatchRoundsOptions) {}

  requestRound(): void {
    if (this.asking) this.askAgain = true;
    else this.schedule(0, true);
  }

  /**
   * The question being answered, or null. Settles when the answer has been
   * turned into routes to search, not when those are found.
   */
  get decision(): Promise<void> | null {
    return this.asking?.answer ?? null;
  }

  getStats(): ExternalDispatchStats {
    const refusedJobs = [...this.refusedIds].filter(
      (id) => this.options.jobs.getJob(id)?.status === "pending"
    ).length;
    return {
      ...this.stats,
      ...(refusedJobs > 0 ? { refusedJobs } : {}),
      failures: { ...this.stats.failures },
      rejections: { ...this.stats.rejections },
    };
  }

  /** Real milliseconds each answered or failed round took. Differs between runs. */
  getLatencies(): readonly number[] {
    return this.latencies;
  }

  reset(): void {
    this.dispose();
    this.askAgain = false;
    this.stats = emptyStats();
    this.latencies = [];
    this.refusals.clear();
    this.fallbackIds.clear();
    this.refusedIds.clear();
  }

  dispose(): void {
    this.run++;
    if (this.scheduled) this.options.timers.clear(this.scheduled.timer);
    this.scheduled = null;
    this.asking?.abort.abort();
    this.asking = null;
  }

  private schedule(delayMs: number, soon: boolean): void {
    // A round that is due soon takes the place of a routine one.
    if (this.scheduled?.soon || (this.scheduled && !soon)) return;
    if (this.scheduled) this.options.timers.clear(this.scheduled.timer);
    const timer = this.options.timers.setTimeout(() => {
      this.scheduled = null;
      this.ask(!soon);
    }, delayMs);
    this.scheduled = { timer, soon };
  }

  private movableJobs(): JobDTO[] {
    return this.options.jobs.getJobs().filter((job) => this.isAssignable(job));
  }

  private isAssignable(job: JobDTO): boolean {
    return job.strategy === "external" && !TERMINAL.has(job.status) && !isOnBoard(job);
  }

  /** @param routine Asked because time passed: worth it even if nothing is waiting. */
  private ask(routine: boolean): void {
    const movable = this.movableJobs();
    if (movable.length === 0) return;
    // A job refused over and over waits for the routine round like everyone else.
    const waiting = movable.some(
      ({ id, status }) => status === "pending" && (this.refusals.get(id) ?? 0) < MAX_REJECTIONS
    );
    if (!routine && !waiting) {
      this.schedule(this.options.intervalMs, false);
      return;
    }

    const { run } = this;
    this.stats.rounds++;
    const snapshot = this.snapshot();
    const abort = new AbortController();
    const started = performance.now();
    const question = this.options.ask(snapshot, abort.signal);
    const answer = question.then(
      (value) => this.take(run, started, () => this.apply(snapshot, value)),
      (error: unknown) => this.take(run, started, () => this.fail(error))
    );
    this.asking = { answer, abort };
  }

  /** Acts on the outcome of a round, unless the run it was about is over. */
  private take(run: number, started: number, act: () => Promise<void>): void {
    if (run !== this.run) return;
    if (this.latencies.length < MAX_LATENCIES) this.latencies.push(performance.now() - started);
    void act()
      .catch((error: unknown) => logger.error(`Dispatch round failed: ${error}`))
      .finally(() => {
        if (run !== this.run) return;
        if (this.askAgain) this.schedule(0, true);
        else if (this.movableJobs().length > 0) this.schedule(this.options.intervalMs, false);
        this.askAgain = false;
      });
    // The routes are being searched from here on, which needs no more waiting.
    this.asking = null;
  }

  private snapshot(): DispatchSnapshot {
    const { jobs, timers } = this.options;
    const now = timers.now();
    const open = jobs
      .getJobs()
      .filter((job) => !TERMINAL.has(job.status))
      .filter((job) => job.strategy === "external" || job.vehicleId !== undefined);
    return {
      version: DISPATCH_PROTOCOL_VERSION,
      requestId: `round-${this.stats.rounds}`,
      time: new Date(now).toISOString(),
      timeMs: now,
      detourFactor: round(jobs.planningDetour()),
      jobs: open.map((job) => ({
        id: job.id,
        reference: job.reference,
        status: job.status as DispatchJob["status"],
        demand: demandOf(job),
        vehicleId: job.vehicleId,
        assignable: this.isAssignable(job),
        createdAt: job.createdAt,
        deadline: job.slaDeadline,
        pickup: stopOf(job.pickup),
        dropoff: stopOf(job.dropoff),
      })),
      vehicles: jobs.roster().map((vehicle) => {
        const plan = jobs.planOf(vehicle.id);
        const [lat, lng] = vehicle.position;
        return {
          id: vehicle.id,
          name: vehicle.name,
          type: vehicle.type,
          fleetId: vehicle.fleetId,
          position: { lat, lng },
          speedKmh: round(jobs.planningKmh(vehicle)),
          capacity: jobs.capacityOf(vehicle),
          load: jobs.loadOf(vehicle.id),
          available: jobs.isAvailable(vehicle),
          busyUntil: plan?.serviceEndsAt,
          stops: (plan?.stops ?? []).map(({ jobId, kind }) => ({ jobId, kind })),
        };
      }),
    };
  }

  private async apply(snapshot: DispatchSnapshot, answer: DispatchAnswer): Promise<void> {
    const { jobs } = this.options;
    const asked = new Map(snapshot.jobs.map((job) => [job.id, job]));
    const { plans, rejected } = checkPlans(answer, {
      vehicles: new Map(
        jobs.roster().map((vehicle) => [
          vehicle.id,
          {
            name: vehicle.name,
            available: jobs.isAvailable(vehicle),
            capacity: jobs.capacityOf(vehicle),
            stops: jobs.planOf(vehicle.id)?.stops ?? [],
          },
        ])
      ),
      jobs: new Map(jobs.getJobs().map((job) => [job.id, job])),
      isAssignable: (job) => this.isAssignable(job),
      wasOpen: ({ jobId, kind }: PlannedStop) => asked.get(jobId)?.[kind].done === false,
    });

    const routed = jobs.applyPlans(plans, "external");
    const planned = [...plans.values()].flatMap((stops) => stops.map((stop) => stop.jobId));
    for (const [jobId, rejection] of rejected) this.refuse(jobId, rejection);
    const reasons = new Map(answer.unassigned.map(({ jobId, reason }) => [jobId, reason]));
    for (const job of this.movableJobs()) {
      if (job.status !== "pending" || rejected.has(job.id)) continue;
      this.refusedIds.delete(job.id);
      const reason = reasons.get(job.id);
      const message = `Left waiting by the dispatcher${reason ? `: ${reason}` : ""}`;
      jobs.setPendingReason(job.id, message);
    }

    await routed;
    for (const jobId of new Set(planned)) {
      const job = jobs.getJob(jobId);
      if (!job || job.status !== "pending" || !job.error) this.refusals.delete(jobId);
      // Another dispatch took the vehicle: that is not the dispatcher's mistake.
      else if (job.error !== SUPERSEDED_ROUTE_ERROR) {
        this.refuse(jobId, { code: "unroutable", reason: job.error });
      }
    }
    const lost = this.movableJobs().filter(
      ({ id, status }) => status === "pending" && (this.refusals.get(id) ?? 0) >= MAX_REJECTIONS
    );
    if (lost.length > 0) await this.fallBack(lost);
  }

  /** Notes that part of an answer was refused and tells the job why. */
  private refuse(jobId: string, { code, reason }: Rejection): void {
    const { rejections } = this.stats;
    rejections[code] = (rejections[code] ?? 0) + 1;
    const job = this.options.jobs.getJob(jobId);
    this.stats.lastError = `${job?.reference ?? jobId}: ${reason}`;
    this.warn(`Dispatcher's plan for ${this.stats.lastError} (${code})`);
    if (!job) return;
    this.refusedIds.add(jobId);
    this.refusals.set(jobId, (this.refusals.get(jobId) ?? 0) + 1);
    this.options.jobs.setPendingReason(jobId, `Dispatcher's plan rejected: ${reason}`);
  }

  private async fail(error: unknown): Promise<void> {
    const failure =
      error instanceof DispatchError
        ? error
        : new DispatchError("unreachable", "The dispatcher could not be asked");
    const { failures } = this.stats;
    failures[failure.kind] = (failures[failure.kind] ?? 0) + 1;
    this.stats.lastError = failure.message;
    this.warn(`${failure.message}; fallback: ${this.options.fallback}`);
    const pending = this.movableJobs().filter((job) => job.status === "pending");
    if (this.options.fallback === "none") {
      for (const { id } of pending) this.options.jobs.setPendingReason(id, failure.message);
    }
    await this.fallBack(pending);
  }

  /** Has a built-in strategy assign jobs the dispatcher did not. */
  private async fallBack(pending: JobDTO[]): Promise<void> {
    const { fallback, jobs } = this.options;
    if (fallback === "none") return;
    const strategy: JobAssignmentStrategy = fallback;
    await Promise.all(pending.map(({ id }) => jobs.assignWith(id, strategy)));
    for (const { id, vehicleId, dispatchedBy } of pending) {
      if (vehicleId === undefined || dispatchedBy !== strategy) continue;
      this.fallbackIds.add(id);
      this.refusals.delete(id);
    }
    this.stats.fallbackJobs = this.fallbackIds.size;
  }
}

function emptyStats(): ExternalDispatchStats {
  return { rounds: 0, failures: {}, rejections: {}, fallbackJobs: 0 };
}

function stopOf(stop: JobStop): DispatchStop {
  const [lat, lng] = stop.position;
  return {
    position: { lat, lng },
    label: stop.label,
    window: stop.window && { ...stop.window },
    serviceSeconds: stop.serviceSeconds ?? 0,
    done: stop.arrivedAt !== undefined,
  };
}

/** Tenths of a km/h: finer would only be noise to a dispatcher. */
function round(kmh: number): number {
  return Math.round(kmh * 10) / 10;
}
