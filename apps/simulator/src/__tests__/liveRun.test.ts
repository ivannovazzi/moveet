import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScenarioEventPayload, ScenarioRunRecord } from "@moveet/shared-types";
import { ScenarioRunRecorder } from "../modules/scenario/ScenarioRunRecorder";
import { liveRunSetup, startLiveRun } from "../modules/scenario/liveRun";
import { Simulation } from "../simulation/Simulation";

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");
const PICKUP = { lat: 45.5, lng: -73.57 };
const DROPOFF = { lat: 45.504, lng: -73.564 };

const scenario = {
  name: "live",
  duration: 20,
  events: [
    {
      at: 1,
      action: { type: "create_job", pickup: PICKUP, dropoff: DROPOFF, strategy: "nearest" },
    },
    { at: 2, action: { type: "spawn_vehicles", count: 1 } },
  ],
};

describe("startLiveRun", () => {
  let simulation: Simulation;
  let runs: ScenarioRunRecord[];
  let ends: ScenarioEventPayload[];

  const modules = () => ({
    scenarioManager: simulation.scenarios,
    simulationController: simulation.controller,
    vehicleManager: simulation.vehicles,
    jobManager: simulation.jobs,
  });
  const clock = () => simulation.clock;
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) await simulation.advance(1000);
  };

  function build(adapterURL = "") {
    simulation = new Simulation({
      geojsonPath: FIXTURE_PATH,
      seed: 1,
      config: { vehicleCount: 3, vehicleTypes: undefined, adapterURL },
    });
    simulation.controller.on("reset", () => simulation.jobs.reset());
    simulation.scenarios.setRunRecorder(
      new ScenarioRunRecorder({
        vehicles: simulation.vehicles,
        jobs: simulation.jobs,
        timers: simulation.vehicles.timers,
        context: () => ({
          map: "test",
          seed: null,
          setup: liveRunSetup(simulation.jobs, simulation.vehicles),
        }),
      })
    );
    runs = [];
    ends = [];
    simulation.scenarios.on("scenario:run", (record) => runs.push(record));
    simulation.scenarios.on("scenario:completed", (data) => ends.push(data));
    simulation.scenarios.on("scenario:stopped", (data) => ends.push(data));
  }

  beforeEach(() => build());
  afterEach(() => simulation.dispose());

  it("keeps the fleet, the jobs' own strategies and the tempo when nothing is chosen", async () => {
    clock().setSpeedMultiplier(60);
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await startLiveRun(modules(), {});
    await run(21);

    expect(simulation.jobs.getJobs()[0].strategy).toBe("nearest");
    expect(runs[0].setup).toEqual({
      mode: "live",
      strategy: "nearest",
      forced: false,
      vehicles: 3,
    });
    expect(clock().getState().speedMultiplier).toBe(60);
    expect(ends[0].tempo).toEqual({ during: 60, after: 60 });
  });

  it("dispatches every job of the run by the chosen strategy, and none after it", async () => {
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await startLiveRun(modules(), { strategy: "insertion" });
    await run(21);

    expect(simulation.jobs.getJobs()[0].strategy).toBe("insertion");
    expect(runs[0].setup).toMatchObject({ strategy: "insertion", forced: true });
    const after = simulation.jobs.createJob({
      pickup: PICKUP,
      dropoff: DROPOFF,
      strategy: "nearest",
    });
    await simulation.whileSettling(after);
    expect((await after).strategy).toBe("nearest");
  });

  it("puts the tempo back when the run completes", async () => {
    simulation.scenarios.loadScenarioFromJSON(scenario);
    const told: number[] = [];
    simulation.controller.on("clock", (state) => told.push(state.speedMultiplier));
    await startLiveRun(modules(), { speedMultiplier: 60 });
    expect(clock().getState().speedMultiplier).toBe(60);
    // An operator may speed it up further while it runs.
    clock().setSpeedMultiplier(360);
    await run(21);

    expect(clock().getState().speedMultiplier).toBe(1);
    expect(ends[0].tempo).toEqual({ during: 360, after: 1 });
    // Consoles hear of it, though nobody set the clock by hand.
    expect(told[0]).toBe(60);
    expect(told.at(-1)).toBe(1);
  });

  it("says whether the scenario brings its own vehicles", () => {
    simulation.scenarios.loadScenarioFromJSON(scenario);
    expect(simulation.scenarios.getStatus().scenario?.ownFleet).toBe(true);
    simulation.scenarios.loadScenarioFromJSON({ ...scenario, events: [] });
    expect(simulation.scenarios.getStatus().scenario?.ownFleet).toBe(false);
  });

  it("puts tempo and strategy back when the run is stopped", async () => {
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await startLiveRun(modules(), { speedMultiplier: 60, strategy: "best_eta" });
    simulation.scenarios.stop();

    expect(clock().getState().speedMultiplier).toBe(1);
    expect(simulation.jobs.defaultStrategy).toBe("nearest");
  });

  it("starts with a fresh fleet of the chosen size, at the tempo from before", async () => {
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await startLiveRun(modules(), {});
    await run(21);
    expect(simulation.vehicles.getVehicles()).toHaveLength(4);

    clock().setSpeedMultiplier(10);
    await startLiveRun(modules(), { vehicles: 2 });

    expect(simulation.vehicles.getVehicles()).toHaveLength(2);
    expect(clock().getState().speedMultiplier).toBe(10);
    await run(21);
    expect(runs[1].setup).toMatchObject({ vehicles: 2 });
  });

  it("can start with no vehicles but the scenario's own", async () => {
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await startLiveRun(modules(), { vehicles: 0 });

    expect(simulation.vehicles.getVehicles()).toHaveLength(0);
    await run(3);
    expect(simulation.vehicles.getVehicles().map((v) => v.id)).toEqual(["scenario-0"]);
  });

  it("keeps a running simulation running after it replaced the fleet", async () => {
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await simulation.controller.start({});
    await startLiveRun(modules(), { vehicles: 2 });

    expect(simulation.vehicles.isRunning()).toBe(true);
    simulation.controller.stop();
  });

  it("refuses before it touches the fleet", async () => {
    await expect(startLiveRun(modules(), { vehicles: 1 })).rejects.toThrow("No scenario loaded");
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await expect(startLiveRun(modules(), { vehicles: 1, strategy: "external" })).rejects.toThrow(
      "No external dispatcher is configured"
    );
    expect(simulation.vehicles.getVehicles()).toHaveLength(3);

    await startLiveRun(modules(), { strategy: "best_eta" });
    await expect(startLiveRun(modules(), { vehicles: 1 })).rejects.toThrow("already running");
    expect(simulation.vehicles.getVehicles()).toHaveLength(3);
    expect(simulation.jobs.defaultStrategy).toBe("best_eta");
  });

  it("cannot size a fleet that comes from the adapter", async () => {
    await simulation.dispose();
    build("http://127.0.0.1:9");
    simulation.scenarios.loadScenarioFromJSON(scenario);
    await expect(startLiveRun(modules(), { vehicles: 1 })).rejects.toThrow("adapter");
  });
});
