import path from "path";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDispatchRoutes } from "../../routes/dispatch";
import { scenarioSchema } from "../../modules/scenario/types";
import { Simulation } from "../../simulation/Simulation";

const FIXTURE = path.join(__dirname, "..", "fixtures", "integration-network.geojson");
const PICKUP = { lat: 45.5, lng: -73.57 };
const DROPOFF = { lat: 45.504, lng: -73.564 };

describe("GET /dispatch", () => {
  let simulation: Simulation | undefined;

  afterEach(async () => {
    vi.unstubAllGlobals();
    await simulation?.dispose();
  });

  function start(config: ConstructorParameters<typeof Simulation>[0]["config"] = {}) {
    simulation = new Simulation({
      geojsonPath: FIXTURE,
      seed: 1,
      lockstep: true,
      config: { vehicleCount: 0, vehicleTypes: undefined, adapterURL: "", ...config },
    });
    const app = express();
    app.use(createDispatchRoutes({ jobManager: simulation.jobs, dispatch: simulation.dispatch }));
    return { simulation, get: async () => (await request(app).get("/dispatch")).body };
  }

  it("shows capacity, load and stops, a spawned vehicle's own capacity included", async () => {
    const { simulation, get } = start({ vehicleCapacity: { car: 9 } });
    await simulation.ready();
    const [own, typical] = [2, undefined].map((capacity) => ({
      at: 0,
      action: { type: "spawn_vehicles", count: 1, vehicleTypes: { car: 1 }, capacity },
    }));
    const createJob = (demand: number) => ({
      at: 1,
      action: {
        type: "create_job",
        pickup: PICKUP,
        dropoff: DROPOFF,
        demand,
        strategy: "insertion",
      },
    });
    simulation.scenarios.loadScenario(
      scenarioSchema.parse({
        name: "capacity",
        duration: 60,
        events: [own, typical, createJob(9), createJob(10)],
      })
    );
    simulation.scenarios.startManual();
    for (let i = 0; i < 3; i++) {
      await simulation.whileSettling(simulation.scenarios.advance(1000));
      await simulation.advance(1000);
    }
    const body = await get();
    expect(body).toMatchObject({ strategy: "nearest", external: null });
    expect(body.vehicles).toMatchObject([
      { id: "scenario-0", capacity: 2, load: 0, stops: [] },
      { id: "scenario-1", capacity: 9, stops: [{ kind: "pickup" }, { kind: "dropoff" }] },
    ]);
    expect(body.fleetUse.vehicleSeconds).toBeGreaterThan(0);
    expect(simulation.jobs.getJobs()[1]).toMatchObject({ status: "pending", demand: 10 });
  });

  it("shows how the external dispatcher does, but not where it is", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED dispatch.internal"))
    );
    const { simulation, get } = start({
      externalDispatchUrl: "http://dispatch.internal/hook",
      externalDispatchToken: "t0ken",
      externalDispatchFallback: "none",
    });
    await simulation.ready();
    await simulation.jobs.createJob({ pickup: PICKUP, dropoff: DROPOFF });
    await simulation.advance(1000);
    const body = await get();
    expect(body).toMatchObject({
      strategy: "external",
      external: { fallback: "none", rounds: 1, failures: { unreachable: 1 }, fallbackJobs: 0 },
    });
    expect(JSON.stringify(body)).not.toMatch(/dispatch\.internal|t0ken/);
  });
});
