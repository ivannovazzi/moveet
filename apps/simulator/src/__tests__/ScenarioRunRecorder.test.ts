import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobDTO, VehicleDTO } from "@moveet/shared-types";
import { TrafficTally } from "../modules/traffic/TrafficFlow";
import { ScenarioRunner } from "../headless/ScenarioRunner";
import { ScenarioRunRecorder } from "../modules/scenario/ScenarioRunRecorder";
import { scenarioSchema } from "../modules/scenario/types";

interface Stats {
  avgSpeed: number;
  distanceTraveled: number;
  activeTime: number;
}

/** A two-vehicle world the tests move by hand. */
function makeWorld() {
  const positions = new Map<string, [number, number]>([
    ["a", [0, 0]],
    ["b", [1, 1]],
  ]);
  const stats = new Map<string, Stats>();
  const vehicles = {
    getTrueVehicles: () =>
      [...positions].map(([id, position]) => ({ id, name: id, position }) as VehicleDTO),
    analytics: { getAllStats: () => stats },
    trafficFlow: {
      startTally: vi.fn((tally = new TrafficTally()) => tally),
      stopTally: vi.fn(),
    },
    getTrafficStats: (tally?: TrafficTally) => ({
      model: "realistic" as const,
      stops: tally?.stops ?? 0,
      signalStops: 0,
      signalDelaySeconds: 0,
      maxQueue: 0,
      meanQueued: 0,
      longestQueues: [],
      gridlocksResolved: 0,
    }),
  };
  const jobs = new EventEmitter();
  const routing: { failed: number; lastError?: string } = { failed: 0 };
  return {
    routing,
    vehicles: { ...vehicles, routeManager: { getRoutingStats: () => ({ ...routing }) } },
    jobs,
    stats,
    move(id: string) {
      const [lat, lng] = positions.get(id)!;
      positions.set(id, [lat + 0.001, lng]);
    },
    drive(id: string, km: number, seconds: number) {
      const prev = stats.get(id) ?? { avgSpeed: 0, distanceTraveled: 0, activeTime: 0 };
      stats.set(id, {
        avgSpeed: (km / seconds) * 3600,
        distanceTraveled: prev.distanceTraveled + km,
        activeTime: prev.activeTime + seconds,
      });
    },
  };
}

const scenario = (assertions?: unknown[]) =>
  scenarioSchema.parse({ name: "graded", duration: 60, events: [], assertions });

const job = (id: string, patch: Partial<JobDTO> = {}) =>
  ({ id, status: "pending", slaBreached: false, ...patch }) as JobDTO;

describe("ScenarioRunRecorder", () => {
  let world: ReturnType<typeof makeWorld>;
  let recorder: ScenarioRunRecorder;
  let elapsedMs: number;

  const begin = (assertions?: unknown[]) => recorder.begin(scenario(assertions), () => elapsedMs);
  const tick = (seconds: number, act: () => void = () => {}) => {
    for (let i = 0; i < seconds; i++) {
      elapsedMs += 1000;
      act();
      vi.advanceTimersByTime(1000);
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    world = makeWorld();
    elapsedMs = 0;
    recorder = new ScenarioRunRecorder({
      vehicles: world.vehicles,
      jobs: world.jobs,
      context: () => ({ map: "demo", seed: 7 }),
    });
  });

  afterEach(() => {
    recorder.finish("stopped", 0);
    vi.useRealTimers();
  });

  it("has no result before the first run", () => {
    expect(recorder.result()).toBeNull();
  });

  it("reports a run without assertions as not graded, never passed", () => {
    begin();
    expect(recorder.result()?.verdict).toBe("not_graded");
    const record = recorder.finish("completed", 0)!;
    expect(record.verdict).toBe("not_graded");
    expect(recorder.result()).toMatchObject({ outcome: "completed", verdict: "not_graded" });
  });

  it("treats an empty assertion list as not graded too", () => {
    begin([]);
    expect(recorder.finish("completed", 0)?.verdict).toBe("not_graded");
  });

  it("shows assertions as pending with the value so far, then judges them", () => {
    begin([{ type: "no_stranded_vehicles", idleSeconds: 5 }]);
    tick(3, () => world.move("a"));
    expect(recorder.result()).toMatchObject({ outcome: "running", verdict: "pending" });
    expect(recorder.result()?.assertions[0]).toMatchObject({
      state: "pending",
      expected: "max idle <= 5s",
      actual: "0 stranded, worst idle 3s",
    });
    tick(4, () => world.move("a"));
    const record = recorder.finish("completed", 0)!;
    expect(record.verdict).toBe("failed");
    expect(record.assertions[0]).toMatchObject({
      state: "failed",
      actual: "1 stranded, worst idle 7s",
      detail: "b idle 7s",
    });
  });

  it("passes when every assertion holds", () => {
    begin([{ type: "no_stranded_vehicles", idleSeconds: 5 }]);
    tick(10, () => {
      world.move("a");
      world.move("b");
    });
    expect(recorder.finish("completed", 0)?.verdict).toBe("passed");
  });

  it("fails a run whose action threw, even when every assertion holds", () => {
    const runId = begin([{ type: "job_failures", atMost: 0 }]);
    recorder.addError(runId, { at: 3, action: "dispatch", error: "no such vehicle" });
    const record = recorder.finish("completed", 1)!;
    expect(record.assertions[0].state).toBe("passed");
    expect(record.verdict).toBe("failed");
    expect(record.eventErrors).toHaveLength(1);
  });

  it("fails a run in which a route search broke down, like the headless runner", () => {
    Object.assign(world.routing, { failed: 4, lastError: "before the run" });
    begin([{ type: "job_failures" }]);
    tick(1);
    expect(recorder.result()?.routing).toEqual({ failed: 0 });
    Object.assign(world.routing, { failed: 6, lastError: "worker crashed" });
    tick(1);
    recorder.suspend();
    // Not the run's: the scenario was paused.
    Object.assign(world.routing, { failed: 9, lastError: "while paused" });
    recorder.unsuspend();
    // A simulation reset starts the count again.
    Object.assign(world.routing, { failed: 1, lastError: "worker stuck" });
    const record = recorder.finish("completed", 0)!;
    expect(record.assertions[0].state).toBe("passed");
    expect(record.verdict).toBe("failed");
    expect(record.routing).toEqual({ failed: 3, lastError: "worker stuck" });
    expect(recorder.result()?.routing).toEqual(record.routing);
  });

  it("does not hold earlier route failures against a run", () => {
    Object.assign(world.routing, { failed: 4, lastError: "before the run" });
    begin([{ type: "job_failures" }]);
    tick(2);
    const record = recorder.finish("completed", 0)!;
    expect(record.verdict).toBe("passed");
    expect(record.routing).toEqual({ failed: 0 });
  });

  it("ignores an error that belongs to an earlier run", () => {
    const first = begin([{ type: "job_failures" }]);
    recorder.finish("stopped", 0);
    begin([{ type: "job_failures" }]);
    recorder.addError(first, { at: 0, action: "dispatch", error: "late" });
    expect(recorder.finish("completed", 0)?.verdict).toBe("passed");
  });

  it("does not grade a run that was stopped early", () => {
    begin([{ type: "job_failures" }]);
    const record = recorder.finish("stopped", 0)!;
    expect(record.verdict).toBe("not_graded");
    expect(record.assertions[0].state).toBe("skipped");
  });

  it("counts only the jobs the run created, by their last known state", () => {
    begin([{ type: "all_jobs_completed" }]);
    // An operator's job, created outside the scenario.
    world.jobs.emit("job:created", job("operator"));
    recorder.captureJobs(() => world.jobs.emit("job:created", job("mine")));
    world.jobs.emit("job:updated", job("operator", { status: "failed", error: "nope" }));
    world.jobs.emit("job:updated", job("mine", { status: "en_route", etaToPickupSeconds: 40 }));
    world.jobs.emit("job:updated", job("mine", { status: "complete", etaToPickupSeconds: 40 }));
    const record = recorder.finish("completed", 1)!;
    expect(record.metrics.jobs).toMatchObject({
      total: 1,
      complete: 1,
      failed: 0,
      etaToPickupSeconds: [40],
      errors: [],
    });
    expect(record.verdict).toBe("passed");
  });

  it("measures speed and distance from the start of the run, surviving a stats reset", () => {
    world.drive("a", 100, 3600);
    begin([{ type: "fleet_avg_speed", atLeastKph: 1 }]);
    world.drive("a", 1, 100); // 36 km/h
    tick(1);
    world.stats.clear();
    world.drive("a", 1, 100);
    const { metrics } = recorder.finish("completed", 0)!;
    expect(metrics.vehicles.totalDistanceKm).toBeCloseTo(2);
    // Mean over both vehicles: one at 36 km/h, one that never moved.
    expect(metrics.vehicles.avgSpeedKph).toBeCloseTo(18);
  });

  it("does not count time while suspended as idle", () => {
    begin([{ type: "no_stranded_vehicles", idleSeconds: 5 }]);
    tick(2);
    recorder.suspend();
    vi.advanceTimersByTime(60_000);
    recorder.unsuspend();
    tick(2);
    const { metrics } = recorder.finish("completed", 0)!;
    expect(metrics.vehicles.maxIdleSecondsById).toEqual({ a: 4, b: 4 });
  });

  it("leaves out what vehicles drove while suspended", () => {
    begin([{ type: "fleet_avg_speed", atLeastKph: 1 }]);
    world.drive("a", 1, 100);
    recorder.suspend();
    world.drive("a", 50, 3600);
    recorder.unsuspend();
    world.drive("a", 1, 100);
    tick(1);
    expect(recorder.finish("completed", 0)?.metrics.vehicles.totalDistanceKm).toBeCloseTo(2);
  });

  it("counts the traffic of the run alone, and not while suspended", () => {
    const { startTally, stopTally } = world.vehicles.trafficFlow;
    begin();
    const tally = startTally.mock.results[0].value as TrafficTally;
    tally.stops = 3;
    recorder.suspend();
    expect(stopTally).toHaveBeenLastCalledWith(tally);
    recorder.unsuspend();
    expect(startTally).toHaveBeenLastCalledWith(tally);
    expect(recorder.finish("completed", 0)?.metrics.traffic).toMatchObject({ stops: 3 });
    expect(stopTally).toHaveBeenCalledTimes(2);
  });

  it("produces a complete record", () => {
    vi.setSystemTime(new Date("2026-05-01T10:00:00Z"));
    begin([{ type: "job_failures" }]);
    tick(30);
    const record = recorder.finish("completed", 4)!;
    expect(record).toMatchObject({
      scenario: { name: "graded", duration: 60, eventCount: 0, assertionCount: 1 },
      map: "demo",
      seed: 7,
      startedAt: "2026-05-01T10:00:00.000Z",
      endedAt: "2026-05-01T10:00:30.000Z",
      outcome: "completed",
      eventsExecuted: 4,
      elapsedSeconds: 30,
      assertionsPassed: 1,
      eventErrorCount: 0,
    });
    expect(record.id).toBe(recorder.result()?.runId);
    // A second finish has nothing left to finish.
    expect(recorder.finish("stopped", 0)).toBeNull();
  });

  it("stops listening once finished", () => {
    begin();
    recorder.finish("completed", 0);
    expect(world.jobs.listenerCount("job:updated")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("collects the same metrics as the headless runner for the same run", () => {
    const jobs = [
      job("1", { status: "complete", etaToPickupSeconds: 30, etaToDropoffSeconds: 90 }),
      job("2", { status: "failed", error: "no route", slaBreached: true }),
      job("3", { status: "en_route", etaToPickupSeconds: 50 }),
      job("4", { status: "cancelled" }),
    ];
    const runner = new ScenarioRunner({ scenario: scenario(), geojsonPath: "" }) as unknown as {
      sampleIdle(vehicles: unknown, stepMs: number): void;
      collectMetrics(vehicles: unknown, jobs: unknown, simSeconds: number): unknown;
    };
    runner.sampleIdle(world.vehicles, 1000);
    begin();
    recorder.captureJobs(() => {
      for (const j of jobs) world.jobs.emit("job:created", j);
    });
    tick(12, () => {
      world.move("a");
      world.drive("a", 0.01, 1);
      runner.sampleIdle(world.vehicles, 1000);
    });
    const headless = runner.collectMetrics(world.vehicles, { getJobs: () => jobs }, 12) as {
      vehicles: { avgSpeedKph: number; totalDistanceKm: number };
    };
    const { metrics } = recorder.finish("completed", 0)!;
    expect(metrics.vehicles.avgSpeedKph).toBeCloseTo(headless.vehicles.avgSpeedKph, 6);
    expect(metrics.vehicles.totalDistanceKm).toBeCloseTo(headless.vehicles.totalDistanceKm, 6);
    expect({
      ...metrics,
      vehicles: { ...metrics.vehicles, avgSpeedKph: 0, totalDistanceKm: 0 },
    }).toEqual({
      ...headless,
      vehicles: { ...headless.vehicles, avgSpeedKph: 0, totalDistanceKm: 0 },
    });
  });
});
