/**
 * Pool of worker threads for parallel pathfinding.
 *
 * Each worker holds its own copy of the road-network graph; the main thread only
 * sends lightweight { startId, endId } messages and receives { edgeIds, distance }.
 *
 * Requests wait in a priority queue on the main thread and a worker is only ever
 * handed a couple at a time, so a burst (a whole fleet asking for its first
 * route) takes longer instead of being refused, and a dispatch asked for behind
 * that burst is still served next. A worker that crashes or hangs is restarted
 * and what it was working on is searched again.
 *
 * Workers run as a self-contained esbuild bundle that must not import the
 * zod/dotenv/pino config module, so anything they need from the environment is
 * resolved here and handed over in `workerData` ({@link PathfindingWorkerData}).
 */

import { Worker } from "worker_threads";
import fs from "fs";
import { DEFAULT_LANDMARK_COUNT } from "./pathfinding/landmarks";
import type { PathfindingWorkerData } from "../workers/pathfinding-worker";
import type { HighwayType } from "../types";
import { DEFAULT_PATHFINDING_KERNEL, type PathfindingKernel } from "./pathfinding/routeKernel";
import { defaultPathfindingWorkers } from "./pathfinding/workerCount";
import type { DriveSide } from "./pathfinding/turns";
import type { SpeedOverrideTable } from "./speedprofiles/SpeedProfileStore";
import logger from "../utils/logger";
import { workerBundlePath } from "./workerBundle";

/** Default time a worker may take to answer once a request is handed to it. */
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * The same allowance for a worker that has not answered anything yet: its first
 * request also waits for the thread to parse the network and build its graph.
 */
const DEFAULT_STARTUP_TIMEOUT_MS = 120_000;

/**
 * Requests handed to one worker at a time. Two keeps the next search waiting in
 * the worker's inbox while the main thread is busy; more would only commit
 * requests to an order before their priority is known.
 */
const DEFAULT_MAX_IN_FLIGHT_PER_WORKER = 2;

/** Times a request is handed to a worker before a crash or timeout is final. */
const DEFAULT_MAX_ATTEMPTS = 3;

/** Restarts in a row, without a single answer, after which a worker is given up on. */
const MAX_FRUITLESS_RESTARTS = 5;

/** Backoff between restarts (the first one is immediate). */
const RESTART_BACKOFF_BASE_MS = 100;
const RESTART_BACKOFF_MAX_MS = 5_000;

export interface PathfindingResult {
  edgeIds: string[];
  distance: number;
}

/**
 * Who is served first. A `dispatch` is somebody waiting for an answer (a job,
 * an operator, an assignment probe), a `reroute` keeps a vehicle off a closed
 * road, and `wander` only gives an idle vehicle somewhere to go.
 */
export type RoutePriority = "dispatch" | "reroute" | "wander";

const PRIORITIES: readonly RoutePriority[] = ["dispatch", "reroute", "wander"];

export interface RouteRequestOptions {
  /** Default `dispatch`. */
  priority?: RoutePriority;
  /** Withdraws the request; it rejects with {@link RouteRequestCancelledError} at once. */
  signal?: AbortSignal;
}

/** The caller withdrew the request (a newer one for the same vehicle replaced it). */
export class RouteRequestCancelledError extends Error {
  constructor(message = "Route request cancelled") {
    super(message);
    this.name = "RouteRequestCancelledError";
  }
}

/** No worker can run at all, e.g. the bundle was never built. */
export class PathfindingUnavailableError extends Error {
  constructor(reason: string) {
    super(`Pathfinding is unavailable: ${reason}`);
    this.name = "PathfindingUnavailableError";
  }
}

export interface PathfindingWorkerInit {
  path: string;
  workerData: PathfindingWorkerData;
}

export type PathfindingWorkerHandle = Pick<Worker, "on" | "postMessage" | "terminate">;
export type PathfindingWorkerFactory = (init: PathfindingWorkerInit) => PathfindingWorkerHandle;

/** The error every search will end in while there is no worker bundle, or null when there is one. */
export function missingWorkerBundle(
  path = workerBundlePath("pathfinding-worker")
): PathfindingUnavailableError | null {
  if (fs.existsSync(path)) return null;
  return new PathfindingUnavailableError(
    `worker bundle not found at ${path}; run "npm run build:worker" in apps/simulator`
  );
}

/** Starts a real worker thread from the pre-built bundle. */
export function createPathfindingWorker({ path, workerData }: PathfindingWorkerInit): Worker {
  // Checked here because a Worker on a missing file starts "fine" and only
  // fails later, in every thread, with an error that does not say what to do.
  const missing = missingWorkerBundle(path);
  if (missing) throw missing;
  return new Worker(path, { workerData });
}

export interface PathfindingPoolOptions {
  /** Worker threads; `RoadNetwork` passes `config.pathfindingWorkers` (`PATHFINDING_WORKERS`). */
  poolSize?: number;
  requestTimeoutMs?: number;
  /** Defaults to 120 s, or to `requestTimeoutMs` when that is given. */
  startupTimeoutMs?: number;
  maxInFlightPerWorker?: number;
  /** Times a request is tried before a worker crash or timeout is reported to the caller. */
  maxAttempts?: number;
  /** Starts a worker. Tests replace it to delay, crash or fake one. */
  createWorker?: PathfindingWorkerFactory;
  /**
   * Hold every answer until {@link PathfindingPool.settle}, which hands them
   * out in the order the requests were made. This is what keeps a seeded run
   * independent of which worker happened to be faster.
   */
  holdResults?: boolean;
  /**
   * ALT landmarks each worker precomputes; `0` disables the preprocessing.
   * `RoadNetwork` passes `config.pathfindingLandmarks` (the parsed, clamped
   * `PATHFINDING_LANDMARKS`) so the workers and the main-thread graph agree.
   */
  landmarkCount?: number;
  /** Per-highway-class free-flow factors; must match the main-thread graph's. */
  freeFlowFactors?: Record<HighwayType, number>;
  /** Drive side for turn penalties; must match the main-thread graph's. */
  driveSide?: DriveSide;
  /** Learned speed profile ratio (null/absent = disabled); must match the main-thread graph's. */
  speedProfileRatio?: number | null;
  /** `PATHFINDING_KERNEL`: how the workers search. */
  kernel?: PathfindingKernel;
}

/**
 * Network-wide search inputs a worker remembers between requests. Captured per
 * request, so one that waited in the queue is still searched under the
 * conditions it was asked under.
 */
interface SearchEnvironment {
  weatherFactor: number;
  speedOverrides: SpeedOverrideTable | null;
}

const FRESH_WORKER_ENVIRONMENT: SearchEnvironment = { weatherFactor: 1, speedOverrides: null };

type Outcome = { route: PathfindingResult | null } | { error: Error };

interface RouteRequest {
  id: number;
  message: Record<string, unknown>;
  environment: SearchEnvironment;
  priority: RoutePriority;
  attempts: number;
  /** Set once the search is over; in hold mode the caller has not seen it yet. */
  outcome?: Outcome;
  /** Withdrawn or delivered: whatever still arrives for it is ignored. */
  closed: boolean;
  timer?: ReturnType<typeof setTimeout>;
  resolve: (route: PathfindingResult | null) => void;
  reject: (reason: Error) => void;
  /** Detaches the abort listener. */
  release?: () => void;
}

interface WorkerSlot {
  index: number;
  worker: PathfindingWorkerHandle | null;
  running: Map<number, RouteRequest>;
  /** Has answered at least once since it was started. */
  warm: boolean;
  environment: SearchEnvironment;
  /** Consecutive failures without an answer in between. */
  failures: number;
  restartTimer?: ReturnType<typeof setTimeout>;
  retired: boolean;
}

/** FIFO with O(1) amortised take, plus put-back at the front for retries. */
class RequestQueue {
  private items: RouteRequest[] = [];
  private head = 0;

  push(request: RouteRequest): void {
    this.items.push(request);
  }

  putBack(request: RouteRequest): void {
    if (this.head > 0) this.items[--this.head] = request;
    else this.items.unshift(request);
  }

  /** The next request still wanted. */
  take(): RouteRequest | undefined {
    while (this.head < this.items.length) {
      const request = this.items[this.head++];
      if (this.head > 1_024 && this.head * 2 > this.items.length) {
        this.items = this.items.slice(this.head);
        this.head = 0;
      }
      if (!request.closed) return request;
    }
    this.items = [];
    this.head = 0;
    return undefined;
  }
}

export class PathfindingPool {
  private slots: WorkerSlot[] = [];
  private readonly queues: Record<RoutePriority, RequestQueue> = {
    dispatch: new RequestQueue(),
    reroute: new RequestQueue(),
    wander: new RequestQueue(),
  };
  /** Every request whose caller has not been answered, in request order. */
  private readonly open = new Map<number, RouteRequest>();
  /** Of {@link open}, how many are still being searched or waiting to be. */
  private unfinished = 0;
  private finishedWaiters: Array<() => void> = [];
  private nextId = 0;
  private closed = false;
  private kernelFallbackLogged = false;
  private environment: SearchEnvironment = FRESH_WORKER_ENVIRONMENT;
  private failure: PathfindingUnavailableError | null = null;
  /** Structured-clone form of an incident map, built once per map. */
  private readonly incidentMessages = new WeakMap<Map<string, number>, Record<string, number>>();

  private readonly requestTimeoutMs: number;
  private readonly startupTimeoutMs: number;
  private readonly maxInFlightPerWorker: number;
  private readonly maxAttempts: number;
  private readonly holdResults: boolean;
  private readonly createWorker: PathfindingWorkerFactory;
  private readonly workerInit: PathfindingWorkerInit;

  constructor(geojsonPath: string, optionsOrSize?: PathfindingPoolOptions | number) {
    // Support legacy signature: constructor(geojsonPath, poolSize?)
    const options: PathfindingPoolOptions =
      typeof optionsOrSize === "number" ? { poolSize: optionsOrSize } : (optionsOrSize ?? {});
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.startupTimeoutMs =
      options.startupTimeoutMs ?? options.requestTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.maxInFlightPerWorker = options.maxInFlightPerWorker ?? DEFAULT_MAX_IN_FLIGHT_PER_WORKER;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.holdResults = options.holdResults ?? false;
    this.createWorker = options.createWorker ?? createPathfindingWorker;
    const kernel = options.kernel ?? DEFAULT_PATHFINDING_KERNEL;
    this.workerInit = {
      // A pre-bundled, self-contained file (see workerBundlePath).
      path: workerBundlePath("pathfinding-worker"),
      workerData: {
        geojsonPath,
        landmarkCount: options.landmarkCount ?? DEFAULT_LANDMARK_COUNT,
        freeFlowFactors: options.freeFlowFactors,
        driveSide: options.driveSide,
        speedProfileRatio: options.speedProfileRatio ?? null,
        kernel,
      },
    };

    const size = options.poolSize ?? defaultPathfindingWorkers(kernel);
    for (let index = 0; index < size; index++) {
      const slot: WorkerSlot = {
        index,
        worker: null,
        running: new Map(),
        warm: false,
        environment: FRESH_WORKER_ENVIRONMENT,
        failures: 0,
        retired: false,
      };
      // Throws when no worker can be started at all: there is nothing to retry.
      this.startWorker(slot);
      this.slots.push(slot);
    }
  }

  // ─── Requests ─────────────────────────────────────────────────────

  /**
   * Queues a route search. Resolves with the route, or null when there is none;
   * rejects when it was cancelled, or when the workers failed on it repeatedly.
   */
  public findRoute(
    startId: string,
    endId: string,
    incidentEdges?: Map<string, number>,
    restrictedHighways?: string[],
    arrival?: { edgeId: string; startId: string },
    options: RouteRequestOptions = {}
  ): Promise<PathfindingResult | null> {
    if (this.closed || this.slots.length === 0) return Promise.resolve(null);
    if (this.failure) return Promise.reject(this.failure);
    if (options.signal?.aborted) return Promise.reject(new RouteRequestCancelledError());

    return new Promise<PathfindingResult | null>((resolve, reject) => {
      const id = this.nextId++;
      const message: Record<string, unknown> = { type: "findRoute", id, startId, endId };
      if (incidentEdges) message.incidentEdges = this.incidentMessage(incidentEdges);
      if (restrictedHighways && restrictedHighways.length > 0) {
        message.restrictedHighways = restrictedHighways;
      }
      if (arrival) message.arrival = arrival;

      const request: RouteRequest = {
        id,
        message,
        environment: this.environment,
        priority: options.priority ?? "dispatch",
        attempts: 0,
        closed: false,
        resolve,
        reject,
      };
      const { signal } = options;
      if (signal) {
        const cancel = () => this.cancel(request);
        signal.addEventListener("abort", cancel, { once: true });
        request.release = () => signal.removeEventListener("abort", cancel);
      }
      this.open.set(id, request);
      this.unfinished++;
      this.queues[request.priority].push(request);
      this.pump();
    });
  }

  private incidentMessage(incidentEdges: Map<string, number>): Record<string, number> {
    let message = this.incidentMessages.get(incidentEdges);
    if (!message) {
      message = Object.fromEntries(incidentEdges);
      this.incidentMessages.set(incidentEdges, message);
    }
    return message;
  }

  /** Withdraws a request. Same effect whether it was queued, running or held. */
  private cancel(request: RouteRequest): void {
    if (request.closed) return;
    if (!request.outcome) this.unfinished--;
    this.deliver(request, { error: new RouteRequestCancelledError() });
    this.notifyFinished();
  }

  /** Hands queued requests to workers with room, most urgent first. */
  private pump(): void {
    for (;;) {
      let target: WorkerSlot | undefined;
      for (const slot of this.slots) {
        if (!slot.worker || slot.running.size >= this.maxInFlightPerWorker) continue;
        if (!target || slot.running.size < target.running.size) target = slot;
      }
      if (!target) return;
      let request: RouteRequest | undefined;
      for (const priority of PRIORITIES) {
        request = this.queues[priority].take();
        if (request) break;
      }
      if (!request) return;
      this.send(target, target.worker as PathfindingWorkerHandle, request);
    }
  }

  private send(slot: WorkerSlot, worker: PathfindingWorkerHandle, request: RouteRequest): void {
    request.attempts++;
    slot.running.set(request.id, request);
    const allowance = slot.warm ? this.requestTimeoutMs : this.startupTimeoutMs;
    request.timer = setTimeout(() => {
      // Nothing answers for this long unless the thread is stuck: replace it.
      this.workerDown(
        slot,
        worker,
        `Pathfinding request ${request.id} timed out after ${allowance}ms`
      );
    }, allowance);

    // A worker handles its messages in order, so settings posted here apply to
    // this request and stay until a request with different ones comes along.
    const { weatherFactor, speedOverrides } = request.environment;
    if (slot.environment.weatherFactor !== weatherFactor) {
      worker.postMessage({ type: "weather", factor: weatherFactor });
    }
    if (slot.environment.speedOverrides !== speedOverrides) {
      worker.postMessage({
        type: "speedProfile",
        indices: speedOverrides?.indices ?? new Int32Array(0),
        speeds: speedOverrides?.speeds ?? new Float32Array(0),
      });
    }
    slot.environment = request.environment;
    worker.postMessage(request.message);
  }

  // ─── Outcomes ─────────────────────────────────────────────────────

  private finish(request: RouteRequest, outcome: Outcome): void {
    if (request.closed || request.outcome) return;
    this.unfinished--;
    if (this.holdResults) request.outcome = outcome;
    else this.deliver(request, outcome);
    this.notifyFinished();
  }

  private deliver(request: RouteRequest, outcome: Outcome): void {
    request.closed = true;
    request.release?.();
    this.open.delete(request.id);
    if ("error" in outcome) request.reject(outcome.error);
    else request.resolve(outcome.route);
  }

  private notifyFinished(): void {
    if (this.unfinished > 0 || this.finishedWaiters.length === 0) return;
    const waiters = this.finishedWaiters;
    this.finishedWaiters = [];
    for (const wake of waiters) wake();
  }

  /** Resolves once every request made so far has been searched. No time limit. */
  private async finished(): Promise<void> {
    while (this.unfinished > 0) {
      await new Promise<void>((resolve) => this.finishedWaiters.push(resolve));
    }
  }

  /**
   * Waits until every request made so far has been searched, then answers them
   * all in the order they were made. How long that takes never shows in the
   * result; a stuck worker is handled by the per-request timeout.
   */
  public async settle(): Promise<void> {
    await this.finished();
    for (const request of [...this.open.values()]) {
      if (request.outcome && !request.closed) this.deliver(request, request.outcome);
    }
  }

  // ─── Workers ──────────────────────────────────────────────────────

  private startWorker(slot: WorkerSlot): void {
    const worker = this.createWorker(this.workerInit);
    slot.worker = worker;
    slot.warm = false;
    slot.environment = FRESH_WORKER_ENVIRONMENT;

    worker.on("message", (msg: { type: string; id: number; route: PathfindingResult | null }) => {
      if (msg.type !== "result" || slot.worker !== worker) return;
      const request = slot.running.get(msg.id);
      if (!request) return;
      slot.running.delete(msg.id);
      clearTimeout(request.timer);
      slot.warm = true;
      slot.failures = 0;
      this.finish(request, { route: msg.route });
      this.pump();
    });
    worker.on("message", (msg: { type: string; reason?: string }) => {
      if (msg.type === "kernelFallback") this.logKernelFallback(msg.reason);
    });
    worker.on("error", (error: Error) => {
      this.workerDown(slot, worker, `Pathfinding worker ${slot.index} crashed: ${error.message}`);
    });
    worker.on("exit", (code: number) => {
      this.workerDown(slot, worker, `Pathfinding worker ${slot.index} exited with code ${code}`);
    });
  }

  /** Logs a Blood kernel fallback once per pool: every worker reports the same one. */
  private logKernelFallback(reason: string | undefined): void {
    if (this.kernelFallbackLogged) return;
    this.kernelFallbackLogged = true;
    logger.warn(`Blood pathfinding kernel not used, routing with TypeScript instead: ${reason}`);
  }

  /**
   * A worker crashed, exited or stopped answering. Its requests go back to the
   * front of the queue (each is a pure function of its message, so searching it
   * again gives the same route) and the worker is replaced.
   */
  private workerDown(slot: WorkerSlot, worker: PathfindingWorkerHandle, reason: string): void {
    // An "error" is followed by an "exit" for the same thread; act once.
    if (this.closed || slot.worker !== worker) return;
    slot.worker = null;
    slot.failures++;
    logger.error(`${reason}; ${slot.running.size} request(s) in flight`);
    void Promise.resolve(worker.terminate()).catch(() => undefined);

    // Oldest first, which is the order the worker takes them in: only the first
    // can have caused this, the others were still waiting for their turn.
    const [culprit, ...bystanders] = slot.running.values();
    for (const request of bystanders) request.attempts--;
    const victims = culprit ? [...bystanders.reverse(), culprit] : [];
    slot.running.clear();
    for (const request of victims) {
      clearTimeout(request.timer);
      if (request.closed) continue;
      if (request.attempts < this.maxAttempts) this.queues[request.priority].putBack(request);
      else this.finish(request, { error: new Error(reason) });
    }

    if (slot.failures > MAX_FRUITLESS_RESTARTS) {
      this.retire(slot, reason);
      return;
    }
    if (slot.failures === 1) {
      this.restart(slot);
      return;
    }
    const backoff = Math.min(
      RESTART_BACKOFF_BASE_MS * 2 ** (slot.failures - 2),
      RESTART_BACKOFF_MAX_MS
    );
    slot.restartTimer = setTimeout(() => this.restart(slot), backoff);
  }

  private restart(slot: WorkerSlot): void {
    slot.restartTimer = undefined;
    if (this.closed) return;
    try {
      this.startWorker(slot);
    } catch (error) {
      this.retire(slot, error instanceof Error ? error.message : String(error));
      return;
    }
    this.pump();
  }

  /** Gives up on a worker, and on the pool when it was the last one. */
  private retire(slot: WorkerSlot, reason: string): void {
    slot.retired = true;
    logger.error(`Pathfinding worker ${slot.index} keeps failing and was given up on: ${reason}`);
    if (this.slots.some((other) => !other.retired)) {
      this.pump();
      return;
    }
    this.failure = new PathfindingUnavailableError(reason);
    for (const request of [...this.open.values()]) this.finish(request, { error: this.failure });
  }

  /** Why no route can be searched any more, or null while the pool works. */
  public get unavailable(): Error | null {
    return this.failure;
  }

  // ─── Search settings ──────────────────────────────────────────────

  /**
   * Sets the learned-speed table for every request made from now on. Requests
   * already waiting keep the table they were made under. The typed arrays are
   * structured-cloned to each worker (the table is sparse: only edges with
   * enough samples in the active bucket).
   */
  public setSpeedOverrides(table: SpeedOverrideTable): void {
    this.environment = { ...this.environment, speedOverrides: table };
  }

  /**
   * Sets the global weather speed factor (fleetsim-all-1ajn.5) for every
   * request made from now on, like {@link setSpeedOverrides}. `RoadNetwork`
   * replays the last factor when the pool is lazily created after weather is
   * already set.
   */
  public setWeatherFactor(factor: number): void {
    this.environment = { ...this.environment, weatherFactor: factor };
  }

  // ─── Observability and shutdown ───────────────────────────────────

  /**
   * Number of requests whose caller is still waiting: queued, being searched or
   * held. Exposed for observability and shutdown draining.
   */
  public get pendingCount(): number {
    return this.open.size;
  }

  /**
   * Waits (bounded) for all pending requests to be searched.
   * Returns true if the queue drained within the timeout, false otherwise.
   */
  public async drain(timeoutMs: number): Promise<boolean> {
    if (this.unfinished === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([this.finished(), timeout]);
    clearTimeout(timer);
    return this.unfinished === 0;
  }

  /**
   * Gracefully terminate all workers and reject pending requests.
   */
  public async shutdown(): Promise<void> {
    this.closed = true;
    for (const request of [...this.open.values()]) {
      clearTimeout(request.timer);
      if (!request.outcome) this.unfinished--;
      this.deliver(request, {
        error: new RouteRequestCancelledError("PathfindingPool shutting down"),
      });
    }
    this.notifyFinished();

    const { slots } = this;
    this.slots = [];
    await Promise.all(
      slots.map((slot) => {
        clearTimeout(slot.restartTimer);
        for (const request of slot.running.values()) clearTimeout(request.timer);
        return slot.worker?.terminate();
      })
    );
  }
}
