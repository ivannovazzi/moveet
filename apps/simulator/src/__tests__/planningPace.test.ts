import fs from "node:fs";
import path from "node:path";
import type { JobDTO } from "@moveet/shared-types";
import { describe, expect, it, vi } from "vitest";
import { scenarioSchema } from "../modules/scenario/types";
import { Simulation } from "../simulation/Simulation";
import { calculateDistance } from "../utils/helpers";

vi.mock("../utils/logger", () => {
  const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { default: quiet, createLogger: () => quiet };
});

const ROOT = path.join(__dirname, "..", "..");
const geojsonPath = path.join(ROOT, "assets", "default-map", "network.geojson");
const scenario = scenarioSchema.parse(
  JSON.parse(fs.readFileSync(path.join(ROOT, "data", "scenarios", "delivery-day.json"), "utf8"))
);
const SECONDS = 3000;

describe("the driving times plans are made with", () => {
  it("add up to what the trips take in realistic traffic", async () => {
    const simulation = new Simulation({
      ...{ geojsonPath, seed: 3, lockstep: true, dispatchStrategy: "nearest" },
      config: {
        ...{ vehicleCount: 0, vehicleTypes: undefined, adapterURL: "" },
        trafficModel: "realistic",
        idleVehicles: "hold",
      },
    });
    const { jobs, scenarios, vehicles } = simulation;
    const stopOf = (id: string, kind: "pickup" | "dropoff") => (jobs.getJob(id) as JobDTO)[kind];
    /** The stop each vehicle is driving to, since when, and the seconds planned for it. */
    const underWay = new Map<string, { stop: string; since: number; planned: number }>();
    let [planned, driven, trips] = [0, 0, 0];
    try {
      await simulation.ready();
      scenarios.loadScenario(scenario);
      scenarios.startManual();
      for (let second = 0; second < SECONDS; second++) {
        await simulation.whileSettling(Promise.resolve(scenarios.advance(1000)));
        await simulation.advance(1000);
        for (const vehicle of jobs.roster()) {
          const plan = jobs.planOf(vehicle.id);
          const next = plan?.serviceEndsAt === undefined ? plan?.stops[0] : undefined;
          const key = next && `${next.jobId} ${next.kind}`;
          const trip = underWay.get(vehicle.id);
          if (trip && trip.stop !== key) {
            const [id, kind] = trip.stop.split(" ");
            const { arrivedAt } = stopOf(id, kind as "pickup" | "dropoff");
            expect(arrivedAt).toBeDefined();
            planned += trip.planned;
            driven += (arrivedAt! - trip.since) / 1000;
            trips++;
            underWay.delete(vehicle.id);
          }
          if (!next || !key || underWay.has(vehicle.id)) continue;
          const { position } = stopOf(next.jobId, next.kind);
          const km = calculateDistance(vehicle.position, position) * jobs.planningDetour();
          underWay.set(vehicle.id, {
            stop: key,
            since: vehicles.timers.now(),
            planned: (km / jobs.planningKmh(vehicle)) * 3600,
          });
        }
      }
    } finally {
      await simulation.dispose();
    }
    expect(trips).toBeGreaterThan(20);
    expect(planned / driven).toBeGreaterThan(0.9);
    expect(planned / driven).toBeLessThan(1.1);
  }, 120_000);
});
