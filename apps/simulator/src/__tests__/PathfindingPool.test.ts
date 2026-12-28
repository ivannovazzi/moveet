import { describe, it, expect, afterEach, vi } from "vitest";
import {
  createPathfindingWorker,
  PathfindingPool,
  PathfindingUnavailableError,
  RouteRequestCancelledError,
  type PathfindingPoolOptions,
  type PathfindingWorkerHandle,
} from "../modules/PathfindingPool";
import type { CchTables } from "../modules/pathfinding/cch/cch";
import type { RoadTables } from "../modules/pathfinding/roadTables";
import type { PathfindingWorkerData } from "../workers/pathfinding-worker";
import { WorkerGraph } from "./fixtures/workerGraph";
import { EventEmitter } from "events";
import os from "os";
import path from "path";

const map = new WorkerGraph(path.join(__dirname, "fixtures", "test-network.geojson"));
const at = (id: string) => map.nodeIds.indexOf(id);

describe("PathfindingPool", () => {
  let pool: PathfindingPool;

  afterEach(async () => {
    if (pool) {
      await pool.shutdown();
    }
  });

  it("should find a route between two connected nodes", async () => {
    pool = new PathfindingPool(map.roads, { poolSize: 1 });

    // Main Street goes: 45.5017000,-73.5673000 -> 45.5020000,-73.5670000 -> 45.5023000,-73.5667000
    // First Avenue goes: 45.5023000,-73.5667000 -> 45.5026000,-73.5664000 -> 45.5029000,-73.5661000
    // Main Street is one-way, so route from start of Main to end of First Avenue
    const result = await pool.findRoute(at("45.5017000,-73.5673000"), at("45.5029000,-73.5661000"));

    expect(result).not.toBeNull();
    expect(result!.edges.length).toBeGreaterThan(0);
    expect(result!.distance).toBeGreaterThan(0);
  });

  it("should return null for disconnected nodes", async () => {
    pool = new PathfindingPool(map.roads, { poolSize: 1 });

    // Main Street is one-way, and there is no way round
    const result = await pool.findRoute(at("45.5029000,-73.5661000"), at("45.5017000,-73.5673000"));
    expect(result).toBeNull();
  });

  it("should handle concurrent requests", async () => {
    pool = new PathfindingPool(map.roads, { poolSize: 2 });

    const requests = [
      pool.findRoute(at("45.5017000,-73.5673000"), at("45.5029000,-73.5661000")),
      pool.findRoute(at("45.5017000,-73.5673000"), at("45.5023000,-73.5667000")),
      pool.findRoute(at("45.5020000,-73.5670000"), at("45.5026000,-73.5664000")),
      pool.findRoute(at("45.5023000,-73.5667000"), at("45.5029000,-73.5661000")),
    ];

    const results = await Promise.all(requests);

    // All should resolve (some may be null if no route, but shouldn't throw)
    expect(results).toHaveLength(4);
    // At least the known-connected routes should succeed
    expect(results[0]).not.toBeNull();
    expect(results[3]).not.toBeNull();
  });

  it("should terminate workers cleanly on shutdown", async () => {
    pool = new PathfindingPool(map.roads, { poolSize: 2 });

    // Verify pool works before shutdown
    const result = await pool.findRoute(at("45.5017000,-73.5673000"), at("45.5023000,-73.5667000"));
    expect(result).not.toBeNull();

    // Shutdown should not throw
    await pool.shutdown();

    // After shutdown, findRoute returns null (no workers available)
    const afterShutdown = await pool.findRoute(
      at("45.5017000,-73.5673000"),
      at("45.5023000,-73.5667000")
    );
    expect(afterShutdown).toBeNull();
  });

  it("should return edges of the graph, one after the other", async () => {
    pool = new PathfindingPool(map.roads, { poolSize: 1 });

    const result = await pool.findRoute(at("45.5017000,-73.5673000"), at("45.5023000,-73.5667000"));
    expect(result).not.toBeNull();

    // The edges join up, from the start to the end.
    const edges = result!.edges.map((edge) => map.edges[edge]);
    expect(edges[0].start.id).toBe("45.5017000,-73.5673000");
    expect(edges.at(-1)!.end.id).toBe("45.5023000,-73.5667000");
    for (let i = 1; i < edges.length; i++) expect(edges[i].start).toBe(edges[i - 1].end);
  });
});

// ---------------------------------------------------------------------------
// Tests for queueing, crash handling and per-request timeout.
//
// These inject fake workers to simulate crashes and unresponsive workers
// without needing a real GeoJSON file or pathfinding worker.
// ---------------------------------------------------------------------------

class MockWorker extends EventEmitter {
  postMessage = vi.fn();
  terminate = vi.fn().mockResolvedValue(0);

  /** Ids of the route requests this worker was handed. */
  get handed(): number[] {
    return this.messages("findRoute").map((message) => message.id as number);
  }

  messages(type: string): Array<Record<string, unknown>> {
    return this.postMessage.mock.calls.map(([message]) => message).filter((m) => m.type === type);
  }

  answer(id: number, route: { edges: number[]; distance: number } | null = null): void {
    this.emit("message", { type: "result", id, route });
  }
}

/** Every worker started, replacements included, in order, and what each was given. */
let mockWorkers: MockWorker[];
let handedOver: PathfindingWorkerData[];

function createPool(options: PathfindingPoolOptions = {}): PathfindingPool {
  mockWorkers = [];
  handedOver = [];
  return new PathfindingPool({} as RoadTables, {
    poolSize: 1,
    // With A* all workers start at once, whatever the others do.
    kernel: "blood",
    ...options,
    createWorker: ({ workerData }) => {
      const worker = new MockWorker();
      mockWorkers.push(worker);
      handedOver.push({ ...workerData });
      return worker as unknown as PathfindingWorkerHandle;
    },
  });
}

describe("PathfindingPool - worker crash handling", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("should reject pending requests when a worker emits an error", async () => {
    const pool = createPool({ maxAttempts: 1 });
    const routePromise = pool.findRoute(1, 2);

    mockWorkers[0].emit("error", new Error("Worker segfault"));

    await expect(routePromise).rejects.toThrow("Pathfinding worker 0 crashed: Worker segfault");
    await pool.shutdown();
  });

  it("should reject only the request the crashed worker was on", async () => {
    const pool = createPool({ poolSize: 2, maxAttempts: 1 });

    const promise0 = pool.findRoute(1, 2); // worker 0
    const promise1 = pool.findRoute(3, 4); // worker 1
    const promise2 = pool.findRoute(5, 6); // worker 0, waiting behind request 0
    const promise3 = pool.findRoute(7, 8); // worker 1
    expect(mockWorkers[0].handed).toEqual([0, 2]);

    mockWorkers[0].emit("error", new Error("crash"));

    await expect(promise0).rejects.toThrow("Pathfinding worker 0 crashed");

    // Worker 1 is unaffected
    mockWorkers[1].answer(1, { edges: [7], distance: 1 });
    mockWorkers[1].answer(3);
    await expect(promise1).resolves.toEqual({ edges: [7], distance: 1 });
    await expect(promise3).resolves.toBeNull();

    // The one that was only waiting moves to the replacement
    expect(mockWorkers[2].handed).toEqual([2]);
    mockWorkers[2].answer(2, { edges: [8], distance: 2 });
    await expect(promise2).resolves.toEqual({ edges: [8], distance: 2 });

    await pool.shutdown();
  });

  it("should reject pending requests when a worker exits with non-zero code", async () => {
    const pool = createPool({ maxAttempts: 1 });
    const routePromise = pool.findRoute(1, 2);

    mockWorkers[0].emit("exit", 1);

    await expect(routePromise).rejects.toThrow("Pathfinding worker 0 exited with code 1");
    await pool.shutdown();
  });

  it("should not reject requests on clean exit (code 0)", async () => {
    const pool = createPool();
    const routePromise = pool.findRoute(1, 2);

    mockWorkers[0].emit("exit", 0);

    // Still pending: the replacement worker answers it.
    mockWorkers[1].answer(0);
    await expect(routePromise).resolves.toBeNull();
    await pool.shutdown();
  });

  it("restarts a crashed worker and searches its requests again, once per crash", async () => {
    const pool = createPool();
    const routePromise = pool.findRoute(1, 2);

    // Node reports a crash as an "error" followed by an "exit".
    mockWorkers[0].emit("error", new Error("boom"));
    mockWorkers[0].emit("exit", 1);

    expect(mockWorkers).toHaveLength(2);
    expect(mockWorkers[1].messages("findRoute")).toEqual([
      expect.objectContaining({ id: 0, start: 1, end: 2 }),
    ]);
    // An answer from the dead worker no longer counts.
    mockWorkers[0].answer(0, { edges: [99], distance: 9 });
    mockWorkers[1].answer(0, { edges: [5], distance: 1 });
    await expect(routePromise).resolves.toEqual({ edges: [5], distance: 1 });
    await pool.shutdown();
  });

  it("reports the crash once a request has failed on every attempt", async () => {
    vi.useFakeTimers();
    const pool = createPool({ maxAttempts: 3 });
    const outcome = pool.findRoute(1, 2).catch((error: Error) => error.message);

    for (let attempt = 0; attempt < 3; attempt++) {
      await vi.advanceTimersByTimeAsync(5_000);
      mockWorkers[attempt].emit("error", new Error(`crash ${attempt}`));
    }

    expect(await outcome).toBe("Pathfinding worker 0 crashed: crash 2");
    await pool.shutdown();
  });

  it("gives up when workers keep dying, and says why to everyone", async () => {
    vi.useFakeTimers();
    const pool = createPool();
    const errors = [1, 2, 3].map((start) =>
      pool.findRoute(start, 26).catch((error: Error) => error)
    );

    for (let i = 0; i < 20 && !pool.unavailable; i++) {
      mockWorkers[mockWorkers.length - 1].emit("error", new Error("no graph"));
      await vi.advanceTimersByTimeAsync(10_000);
    }

    expect(pool.unavailable).toBeInstanceOf(PathfindingUnavailableError);
    for (const error of await Promise.all(errors)) {
      expect((error as Error).message).toContain("no graph");
    }
    await expect(pool.findRoute(1, 2)).rejects.toThrow("Pathfinding is unavailable");
    await pool.shutdown();
  });

  it("fails at once, naming the fix, when the worker bundle was never built", () => {
    const missing = path.join(os.tmpdir(), "no-such-bundle.cjs");
    expect(() =>
      createPathfindingWorker({ path: missing, workerData: {} as PathfindingWorkerData })
    ).toThrow(/npm run build:worker/);
  });

  it("should timeout requests that never receive a response", async () => {
    vi.useFakeTimers();
    const pool = createPool({ requestTimeoutMs: 500, maxAttempts: 1 });
    const routePromise = pool.findRoute(1, 2);

    vi.advanceTimersByTime(501);

    await expect(routePromise).rejects.toThrow("timed out after 500ms");
    // The stuck thread is replaced, not left to block the queue.
    expect(mockWorkers[0].terminate).toHaveBeenCalled();
    expect(mockWorkers).toHaveLength(2);
    await pool.shutdown();
  });

  it("should not timeout requests that complete in time", async () => {
    vi.useFakeTimers();
    const pool = createPool({ requestTimeoutMs: 5000 });
    const routePromise = pool.findRoute(1, 2);

    mockWorkers[0].answer(0, { edges: [5], distance: 42 });
    await expect(routePromise).resolves.toEqual({ edges: [5], distance: 42 });

    // Advance past timeout - nothing should happen (timer was cleared)
    vi.advanceTimersByTime(6000);
    expect(mockWorkers).toHaveLength(1);
    await pool.shutdown();
  });

  it("does not count the time a request waits in the queue towards its timeout", async () => {
    vi.useFakeTimers();
    const pool = createPool({ requestTimeoutMs: 500, maxInFlightPerWorker: 1, maxAttempts: 1 });
    const first = pool.findRoute(1, 2);
    const second = pool.findRoute(3, 4);

    vi.advanceTimersByTime(400);
    mockWorkers[0].answer(0);
    vi.advanceTimersByTime(400);
    mockWorkers[0].answer(1);

    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBeNull();
    await pool.shutdown();
  });

  it("should clear timers on shutdown", async () => {
    vi.useFakeTimers();
    const pool = createPool({ requestTimeoutMs: 5000 });
    const routePromise = pool.findRoute(1, 2);
    const rejected = expect(routePromise).rejects.toThrow("PathfindingPool shutting down");
    // Withdrawn, not failed: a map switch or shutdown must not log a failure per vehicle.
    const withdrawn = expect(routePromise).rejects.toBeInstanceOf(RouteRequestCancelledError);

    await pool.shutdown();
    await rejected;
    await withdrawn;

    expect(vi.getTimerCount()).toBe(0);
  });

  it("should handle multiple pending requests timing out", async () => {
    vi.useFakeTimers();
    const pool = createPool({ requestTimeoutMs: 200, maxAttempts: 1 });
    const outcomes = [pool.findRoute(1, 2), pool.findRoute(3, 4), pool.findRoute(5, 6)].map(
      (promise) => promise.catch((error: Error) => error.message)
    );

    await vi.advanceTimersByTimeAsync(2_000);

    for (const outcome of await Promise.all(outcomes)) expect(outcome).toContain("timed out");
    await pool.shutdown();
  });
});

describe("PathfindingPool - queue", () => {
  it("queues any number of requests instead of refusing them", async () => {
    const pool = createPool();
    const promises = Array.from({ length: 5_000 }, (_, i) => pool.findRoute(i, 26));

    expect(pool.pendingCount).toBe(5_000);
    // Only a couple are committed to the worker at a time.
    expect(mockWorkers[0].handed).toEqual([0, 1]);

    for (let i = 0; i < 5_000; i++) mockWorkers[0].answer(i);
    await expect(Promise.all(promises)).resolves.toHaveLength(5_000);
    expect(mockWorkers[0].handed).toEqual(Array.from({ length: 5_000 }, (_, i) => i));
    await pool.shutdown();
  });

  it("serves dispatches before reroutes before random wandering", async () => {
    const pool = createPool({ maxInFlightPerWorker: 1 });
    const priorities = ["wander", "wander", "reroute", "dispatch", "wander", "dispatch"] as const;
    const promises = priorities.map((priority, i) =>
      pool.findRoute(i, 26, undefined, undefined, undefined, { priority })
    );

    for (let i = 0; i < priorities.length; i++) mockWorkers[0].answer(mockWorkers[0].handed[i]);
    await Promise.all(promises);

    // 0 was already on the worker when the others arrived.
    expect(mockWorkers[0].handed).toEqual([0, 3, 5, 2, 1, 4]);
    await pool.shutdown();
  });

  it("never searches a request cancelled while it was queued", async () => {
    const pool = createPool({ maxInFlightPerWorker: 1 });
    const first = pool.findRoute(1, 26);
    const abort = new AbortController();
    const second = pool.findRoute(2, 26, undefined, undefined, undefined, {
      signal: abort.signal,
    });
    const third = pool.findRoute(3, 26);

    abort.abort();
    await expect(second).rejects.toBeInstanceOf(RouteRequestCancelledError);
    expect(pool.pendingCount).toBe(2);

    mockWorkers[0].answer(0);
    mockWorkers[0].answer(2);
    await Promise.all([first, third]);
    expect(mockWorkers[0].handed).toEqual([0, 2]);
    await pool.shutdown();
  });

  it("ignores the answer to a request cancelled while it was searched", async () => {
    const pool = createPool({ maxInFlightPerWorker: 1 });
    const abort = new AbortController();
    const cancelled = pool.findRoute(1, 26, undefined, undefined, undefined, {
      signal: abort.signal,
    });
    const next = pool.findRoute(2, 26);
    abort.abort();
    await expect(cancelled).rejects.toBeInstanceOf(RouteRequestCancelledError);

    mockWorkers[0].answer(0, { edges: [99], distance: 1 });
    mockWorkers[0].answer(1);
    await expect(next).resolves.toBeNull();
    await pool.shutdown();
  });

  it("searches a waiting request under the weather it was asked under", async () => {
    const pool = createPool({ maxInFlightPerWorker: 1 });
    const promises = [pool.findRoute(1, 26), pool.findRoute(2, 26)];
    pool.setWeatherFactor(0.5);
    promises.push(pool.findRoute(3, 26));

    for (const id of [0, 1, 2]) mockWorkers[0].answer(id);
    await Promise.all(promises);

    const sequence = mockWorkers[0].postMessage.mock.calls.map(([m]) =>
      m.type === "weather" ? `weather ${m.factor}` : m.id
    );
    expect(sequence).toEqual([0, 1, "weather 0.5", 2]);
    await pool.shutdown();
  });

  it("gives a replacement worker the current weather before anything else", async () => {
    const pool = createPool();
    pool.setWeatherFactor(0.7);
    const promise = pool.findRoute(1, 26);
    mockWorkers[0].emit("error", new Error("boom"));

    expect(mockWorkers[1].postMessage.mock.calls.map(([m]) => m.type)).toEqual([
      "weather",
      "findRoute",
    ]);
    mockWorkers[1].answer(0);
    await promise;
    await pool.shutdown();
  });

  it("holds results until settle and then hands them out in request order", async () => {
    const pool = createPool({ poolSize: 2, holdResults: true });
    const order: number[] = [];
    const promises = [1, 2, 3].map((start) =>
      pool.findRoute(start, 26).then(() => order.push(start))
    );

    mockWorkers[1].answer(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual([]);

    const settled = pool.settle();
    mockWorkers[0].answer(2);
    mockWorkers[0].answer(0);
    await settled;
    await Promise.all(promises);
    expect(order).toEqual([1, 2, 3]);
    expect(pool.pendingCount).toBe(0);
    await pool.shutdown();
  });

  it("should expose the pending queue depth via pendingCount", async () => {
    const pool = createPool();
    expect(pool.pendingCount).toBe(0);

    const p1 = pool.findRoute(1, 2);
    const p2 = pool.findRoute(3, 4);
    expect(pool.pendingCount).toBe(2);

    mockWorkers[0].answer(0);
    expect(pool.pendingCount).toBe(1);
    mockWorkers[0].answer(1);
    expect(pool.pendingCount).toBe(0);

    await Promise.all([p1, p2]);
    await pool.shutdown();
  });

  it("drain should resolve true once pending requests settle and false on timeout", async () => {
    const pool = createPool();

    // Nothing pending: drains immediately
    await expect(pool.drain(100)).resolves.toBe(true);

    const p1 = pool.findRoute(1, 2);

    // Still pending: bounded wait returns false
    await expect(pool.drain(120)).resolves.toBe(false);

    // Settle the request: drain now succeeds
    mockWorkers[0].answer(0);
    await expect(pool.drain(500)).resolves.toBe(true);

    await p1;
    await pool.shutdown();
  });
});

describe("PathfindingPool - shared hierarchy", () => {
  const tables = { arcCount: 3 } as CchTables;
  const ready = (worker: MockWorker) => worker.emit("message", { type: "hierarchy", tables });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("has the first worker prepare it and starts the others with the result", async () => {
    const pool = createPool({ poolSize: 3, kernel: "hierarchy" });
    const promises = [1, 2, 3, 4].map((start) => pool.findRoute(start, 26));
    expect(mockWorkers).toHaveLength(1);
    expect(handedOver[0].hierarchy).toBeUndefined();
    expect(mockWorkers[0].handed).toEqual([0, 1]);

    ready(mockWorkers[0]);
    expect(mockWorkers).toHaveLength(3);
    expect(handedOver.slice(1).map((data) => data.hierarchy)).toEqual([tables, tables]);
    // What was waiting goes to them.
    expect(
      mockWorkers
        .slice(1)
        .flatMap((worker) => worker.handed)
        .sort()
    ).toEqual([2, 3]);

    for (const worker of mockWorkers) worker.handed.forEach((id) => worker.answer(id));
    await Promise.all(promises);
    await pool.shutdown();
  });

  it("gives it to replacements", async () => {
    const pool = createPool({ kernel: "hierarchy" });
    ready(mockWorkers[0]);
    mockWorkers[0].emit("error", new Error("boom"));
    expect(handedOver[1].hierarchy).toBe(tables);
    await pool.shutdown();
  });

  it("has another worker prepare it once the first is given up on", async () => {
    vi.useFakeTimers();
    const pool = createPool({ poolSize: 2, kernel: "hierarchy", maxAttempts: 100 });
    const promise = pool.findRoute(1, 2);
    let crashes = 0;
    // @ts-expect-error: private, to see when the first one is given up on.
    while (!pool.slots[0].retired && ++crashes < 20) {
      mockWorkers.at(-1)!.emit("error", new Error("boom"));
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(pool.unavailable).toBeNull();
    expect(mockWorkers).toHaveLength(crashes + 1);

    ready(mockWorkers.at(-1)!);
    mockWorkers.at(-1)!.answer(0);
    await expect(promise).resolves.toBeNull();
    await pool.shutdown();
  });

  it("starts nothing more after a shutdown", async () => {
    const pool = createPool({ poolSize: 2, kernel: "hierarchy" });
    await pool.shutdown();
    ready(mockWorkers[0]);
    expect(mockWorkers).toHaveLength(1);
  });
});
