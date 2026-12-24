import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ScenarioRunRecorder } from "../modules/scenario/ScenarioRunRecorder";
import { ScenarioRunner } from "../headless/ScenarioRunner";
import { scenarioSchema } from "../modules/scenario/types";
import { Simulation } from "../simulation/Simulation";

const ROOT = path.join(__dirname, "..", "..");
const geojsonPath = path.join(ROOT, "assets", "default-map", "network.geojson");
const scenario = scenarioSchema.parse(
  JSON.parse(fs.readFileSync(path.join(ROOT, "data", "scenarios", "delivery-day.json"), "utf8"))
);
const SECONDS = 1500;

describe("a day of shared vans", () => {
  it("never overloads one, serves pickups first, and grades alike live and headless", async () => {
    const config = {
      ...{ vehicleCount: 0, vehicleTypes: undefined, adapterURL: "" },
      idleVehicles: "hold" as const,
    };
    const simulation = new Simulation({
      ...{ geojsonPath, seed: 3, lockstep: true, config, dispatchStrategy: "insertion" },
    });
    try {
      const { jobs, scenarios, vehicles, dispatch } = simulation;
      await simulation.ready();
      const recorder = new ScenarioRunRecorder({
        vehicles,
        jobs,
        context: () => ({ map: "demo", seed: 3 }),
        timers: vehicles.timers,
        fleetUse: () => dispatch.metrics.totals(),
      });
      let ms = 0;
      recorder.begin(scenario, () => ms);
      scenarios.loadScenario(scenario);
      scenarios.startManual();
      let shared = 0;
      for (; ms < SECONDS * 1000; ms += 1000) {
        await simulation.whileSettling(
          Promise.resolve(recorder.captureJobs(() => scenarios.advance(1000)))
        );
        await simulation.advance(1000);
        for (const vehicle of jobs.roster()) {
          const load = jobs.loadOf(vehicle.id);
          expect(load).toBeLessThanOrEqual(jobs.capacityOf(vehicle));
          const stops = jobs.planOf(vehicle.id)?.stops ?? [];
          if (stops.filter((stop) => stop.kind === "dropoff").length > 1) shared++;
        }
        for (const { pickup, dropoff } of jobs.getJobs()) {
          if (dropoff.arrivedAt !== undefined) {
            expect(dropoff.arrivedAt).toBeGreaterThanOrEqual(pickup.departedAt!);
          }
        }
      }
      expect(shared).toBeGreaterThan(0);

      const live = recorder.finish("completed", 0)!.metrics;
      const { metrics: headless } = await new ScenarioRunner({
        ...{ scenario, geojsonPath, seed: 3, maxSimSeconds: SECONDS, strategy: "insertion" },
        dispatch: { idleVehicles: "hold" },
      }).run();
      expect(live.jobs).toEqual(headless.jobs);
      for (const { fleetUse, vehicles } of [live, headless]) {
        const { loadedKm, emptyKm, otherKm } = fleetUse!;
        expect(vehicles.totalDistanceKm).toBeCloseTo(loadedKm + emptyKm + otherKm, 6);
      }
      expect(live.vehicles.avgSpeedKph).toBeCloseTo(headless.vehicles.avgSpeedKph, 6);
      for (const key of ["loadedKm", "emptyKm", "otherKm", "utilisation"] as const) {
        expect(live.fleetUse![key]).toBeCloseTo(headless.fleetUse![key], 6);
      }
    } finally {
      await simulation.dispose();
    }
  }, 120_000);
});
