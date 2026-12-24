import { EventEmitter } from "events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VehicleDTO } from "@moveet/shared-types";
import type { IncidentManager } from "../modules/IncidentManager";
import type { JobManager } from "../modules/JobManager";
import type { SimulationController } from "../modules/SimulationController";
import type { VehicleManager } from "../modules/VehicleManager";
import { ScenarioManager } from "../modules/scenario/ScenarioManager";
import { ScenarioRunRecorder } from "../modules/scenario/ScenarioRunRecorder";
import { SimulationClock } from "../modules/SimulationClock";
import { SimulationTimers } from "../utils/timers";

const PICKUP = { lat: 0, lng: 0 };

describe("live scenario grading", () => {
  let manager: ScenarioManager;
  let jobs: EventEmitter & { createJob: ReturnType<typeof vi.fn> };
  let setDirections: ReturnType<typeof vi.fn>;
  let onMap: VehicleDTO[];
  let vehicles: VehicleManager;
  const events: Array<[string, Record<string, unknown>]> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    events.length = 0;
    onMap = [];
    vehicles = {
      isRunning: () => true,
      getVehicles: () => onMap,
      spawnVehicle: (id: string) => onMap.push({ id } as VehicleDTO),
      getTrueVehicles: () => [{ id: "a", position: [0, 0] } as unknown as VehicleDTO],
      analytics: { getAllStats: () => new Map() },
      routeManager: { getRoutingStats: () => ({ failed: 0 }) },
    } as unknown as VehicleManager;
    jobs = Object.assign(new EventEmitter(), {
      createJob: vi.fn(async () => {
        jobs.emit("job:created", { id: "j1", status: "pending" });
        jobs.emit("job:updated", { id: "j1", status: "complete" });
      }),
    });
    setDirections = vi.fn().mockResolvedValue([]);
    manager = new ScenarioManager(
      vehicles,
      { clearAll: vi.fn() } as unknown as IncidentManager,
      { setDirections } as unknown as SimulationController,
      jobs as unknown as JobManager
    );
    manager.setRunRecorder(
      new ScenarioRunRecorder({ vehicles, jobs, context: () => ({ map: "demo", seed: null }) })
    );
    for (const type of ["run", "completed", "stopped", "event-error"]) {
      manager.on(`scenario:${type}`, (data) => events.push([type, data]));
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const load = (extra: Record<string, unknown> = {}) =>
    manager.loadScenarioFromJSON({ name: "live", duration: 10, events: [], ...extra });

  it("describes the loaded scenario and has no run yet", () => {
    load({ description: "why", assertions: [{ type: "all_jobs_completed" }] });
    expect(manager.getStatus()).toMatchObject({
      scenario: { name: "live", description: "why", assertionCount: 1 },
      simulationRunning: true,
      run: null,
    });
  });

  it("grades a completed run, in status and on the completion event", async () => {
    load({
      events: [{ at: 1, action: { type: "create_job", pickup: PICKUP, dropoff: PICKUP } }],
      assertions: [
        { type: "all_jobs_completed" },
        { type: "no_stranded_vehicles", idleSeconds: 5 },
      ],
    });
    manager.start();
    expect(manager.getStatus().run).toMatchObject({ outcome: "running", verdict: "pending" });
    await vi.advanceTimersByTimeAsync(10_000);

    const run = manager.getStatus().run!;
    expect(run.outcome).toBe("completed");
    expect(run.verdict).toBe("failed");
    expect(run.assertions.map((a) => a.state)).toEqual(["passed", "failed"]);

    // The record is announced before the completion, so a store has it by the
    // time a client reacts.
    expect(events.map(([type]) => type)).toEqual(["run", "completed"]);
    expect(events[0][1]).toMatchObject({ id: run.runId, eventsExecuted: 1, map: "demo" });
    expect(events[1][1].run).toEqual(run);
  });

  it("does not call a run without assertions passed", async () => {
    load();
    manager.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(manager.getStatus().run?.verdict).toBe("not_graded");
  });

  it("announces a rejected action with its own index, and fails the run", async () => {
    setDirections.mockRejectedValue(new Error("unknown vehicle"));
    load({
      events: [
        { at: 0, action: { type: "dispatch", vehicleId: "x", waypoints: [PICKUP] } },
        { at: 5, action: { type: "clear_incidents" } },
      ],
      assertions: [{ type: "job_failures" }],
    });
    manager.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events[0]).toEqual([
      "event-error",
      { index: 0, at: 0, action: "dispatch", error: "unknown vehicle" },
    ]);
    expect(manager.getStatus().run?.verdict).toBe("failed");
  });

  it("numbers the vehicles it spawns from 0, whatever else is on the map", async () => {
    onMap = [{ id: "0" }, { id: "1" }] as VehicleDTO[];
    load({
      events: [
        { at: 0, action: { type: "spawn_vehicles", count: 2 } },
        { at: 1, action: { type: "spawn_vehicles", count: 1, vehicleTypes: { truck: 1 } } },
      ],
    });
    manager.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onMap.map((v) => v.id)).toEqual(["0", "1", "scenario-0", "scenario-1", "scenario-2"]);
  });

  it("counts a dispatch the simulator refused as a failed event", async () => {
    setDirections.mockResolvedValue([
      { vehicleId: "x", status: "error", error: "Vehicle not found" },
    ]);
    load({
      events: [{ at: 0, action: { type: "dispatch", vehicleId: "x", waypoints: [PICKUP] } }],
      assertions: [{ type: "job_failures" }],
    });
    manager.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(manager.getStatus().run).toMatchObject({
      verdict: "failed",
      eventErrors: [{ at: 0, action: "dispatch", error: expect.stringContaining("not found") }],
    });
  });

  it("counts an incident that names no road as a failed event", async () => {
    load({
      events: [
        {
          at: 0,
          action: { type: "create_incident", edgeIds: [], incidentType: "closure", duration: 60 },
        },
      ],
    });
    manager.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(manager.getStatus().run?.eventErrors).toHaveLength(1);
  });

  it("records a stopped run as not graded", () => {
    load({ assertions: [{ type: "job_failures" }] });
    manager.start();
    vi.advanceTimersByTime(3000);
    manager.stop();
    expect(events.map(([type]) => type)).toEqual(["run", "stopped"]);
    expect(events[0][1]).toMatchObject({ outcome: "stopped", elapsedSeconds: 3 });
    expect(manager.getStatus().run).toMatchObject({ outcome: "stopped", verdict: "not_graded" });
  });

  it("stops the running scenario when another is loaded", () => {
    load();
    manager.start();
    load({ name: "next" });
    expect(events.map(([type]) => type)).toEqual(["run", "stopped"]);
    expect(events[1][1].name).toBe("live");
    expect(manager.getStatus()).toMatchObject({
      state: "idle",
      scenario: { name: "next" },
      run: null,
    });
  });

  it("keeps the running scenario when the replacement is invalid", () => {
    load();
    manager.start();
    expect(() => load({ duration: -1 })).toThrow();
    expect(manager.getStatus().state).toBe("running");
  });

  it("does not grade idle time while the scenario is paused", () => {
    load({ assertions: [{ type: "no_stranded_vehicles", idleSeconds: 8 }] });
    manager.start();
    vi.advanceTimersByTime(2000);
    manager.pause();
    vi.advanceTimersByTime(60_000);
    manager.resume();
    vi.advanceTimersByTime(8000);
    // 10 s of scenario time, all of it idle: not the 70 s of wall time.
    expect(manager.getStatus().run?.assertions[0].actual).toBe("1 stranded, worst idle 10s");
  });

  it("measures on simulated time: frozen while the simulation is, faster at a higher speed", () => {
    const clock = new SimulationClock({ timelineStart: 0 });
    const timers = new SimulationTimers(clock);
    const live = new ScenarioManager(
      vehicles,
      {} as IncidentManager,
      {} as SimulationController,
      undefined,
      undefined,
      timers
    );
    live.setRunRecorder(new ScenarioRunRecorder({ vehicles, timers }));
    live.loadScenarioFromJSON({
      name: "live",
      duration: 10,
      events: [],
      assertions: [{ type: "no_stranded_vehicles", idleSeconds: 8 }],
    });
    live.start();
    const worstIdle = () => live.getStatus().run?.assertions[0].actual;

    vi.advanceTimersByTime(60_000);
    expect(worstIdle()).toBe("0 stranded, worst idle 0s");
    // No real time passes here at all.
    for (let i = 0; i < 5; i++) {
      clock.advance(1000);
      timers.runDue();
    }
    expect(worstIdle()).toBe("0 stranded, worst idle 5s");
    for (let i = 0; i < 5; i++) {
      clock.advance(1000);
      timers.runDue();
    }
    expect(live.getStatus().run).toMatchObject({ outcome: "completed", verdict: "failed" });
    expect(worstIdle()).toBe("1 stranded, worst idle 10s");
    expect(timers.size).toBe(0);
  });

  it("leaves headless runs to their own runner", async () => {
    load({ assertions: [{ type: "job_failures" }] });
    manager.startManual();
    await manager.advance(10_000);
    expect(manager.getStatus().run).toBeNull();
    expect(events.map(([type]) => type)).toEqual(["completed"]);
    expect(events[0][1]).not.toHaveProperty("run");
  });
});
