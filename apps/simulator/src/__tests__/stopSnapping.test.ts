import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { ScenarioRunner } from "../headless/ScenarioRunner";
import { RoadNetwork } from "../modules/RoadNetwork";
import { scenarioSchema } from "../modules/scenario/types";
import { Simulation } from "../simulation/Simulation";

vi.mock("../utils/logger", async (original) => {
  const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { ...(await original<object>()), default: quiet, createLogger: () => quiet };
});

/** [lat, lon]. A square of two-way streets, and two streets nothing leads to. */
const AT: Record<string, [number, number]> = {
  m1: [0, 0],
  m2: [0, 0.01],
  m3: [0.01, 0.01],
  m4: [0.01, 0],
  // About 330 m and 440 m from m1.
  near1: [-0.003, 0],
  near2: [-0.004, 0],
  // More than 2 km from anything.
  far1: [0.03, 0],
  far2: [0.031, 0],
};
const STREETS = ["m1 m2", "m2 m3", "m3 m4", "m4 m1", "near1 near2", "far1 far2"];

const place = (name: string) => ({ lat: AT[name][0], lng: AT[name][1] });
const CUT_OFF = "is cut off from the main road network: no connected road within 500 m";

describe("stops on roads cut off from the rest of the map", () => {
  let dir: string;
  let geojsonPath: string;
  let network: RoadNetwork;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-stops-"));
    geojsonPath = path.join(dir, "network.geojson");
    const features = STREETS.map((street) => ({
      type: "Feature",
      properties: { id: street, name: street, highway: "residential" },
      geometry: {
        type: "LineString",
        coordinates: street.split(" ").map((name) => [AT[name][1], AT[name][0]]),
      },
    }));
    fs.writeFileSync(geojsonPath, JSON.stringify({ type: "FeatureCollection", features }));
    network = new RoadNetwork(geojsonPath);
  });

  afterAll(() => fs.rmSync(dir, { recursive: true }));

  const simulate = async (test: (simulation: Simulation) => Promise<void>) => {
    const simulation = new Simulation({
      geojsonPath,
      seed: 1,
      lockstep: true,
      config: { vehicleCount: 1, vehicleTypes: undefined, adapterURL: "", idleVehicles: "hold" },
    });
    try {
      await simulation.ready();
      await test(simulation);
    } finally {
      await simulation.dispose();
    }
  };

  it("snaps a stop to the nearest node of the main part", () => {
    expect(network.findNearestNode(AT.near2).coordinates).toEqual(AT.near2);
    expect(network.findStopNode(AT.near2)?.coordinates).toEqual(AT.m1);
    expect(network.findStopNode(AT.m3)?.coordinates).toEqual(AT.m3);
  });

  it("has no node for a stop too far from the main part", () => {
    expect(network.findStopNode(AT.far1)).toBeNull();
    // Off the road, but with the main part as its nearest road: as before.
    expect(network.findStopNode([0.005, -0.02])).not.toBeNull();
    // Far off the road, with a street close to the main part as its nearest road.
    expect(network.findStopNode([-0.02, 0])?.coordinates).toEqual(AT.m1);
  });

  it("refuses a job at creation when a stop cannot be reached", () =>
    simulate(async ({ jobs }) => {
      const created = vi.fn();
      jobs.on("job:created", created);
      await expect(jobs.createJob({ pickup: place("far1"), dropoff: place("m3") })).rejects.toThrow(
        `pickup ${CUT_OFF}`
      );
      await expect(
        jobs.createJob({ pickup: place("m1"), dropoff: place("far2") })
      ).rejects.toMatchObject({ reasons: [`dropoff ${CUT_OFF}`] });
      expect(created).not.toHaveBeenCalled();
      expect(jobs.getJobs()).toEqual([]);
    }));

  it("snaps and refuses the stops of a dispatch alike", () =>
    simulate(async (simulation) => {
      const { vehicles } = simulation;
      const { id } = vehicles.getTrueVehicles()[0];
      const send = (search: Promise<unknown>) => simulation.whileSettling(search);

      expect(await send(vehicles.findAndSetRoutes(id, AT.near2))).toMatchObject({
        status: "ok",
        snappedTo: AT.m1,
      });
      expect(await send(vehicles.findAndSetRoutes(id, AT.far1))).toMatchObject({
        status: "error",
        error: `Destination ${CUT_OFF}`,
      });
      const trip = [{ position: AT.m3 }, { position: AT.far1 }];
      expect(await send(vehicles.findAndSetWaypointRoutes(id, trip))).toMatchObject({
        status: "error",
        error: `Waypoint 1 ${CUT_OFF}`,
        failedWaypoint: 1,
      });
      expect(await send(vehicles.estimateTo(id, AT.far1))).toBeNull();
    }));

  it("still places a vehicle on such a street when asked to", () =>
    simulate(async ({ vehicles }) => {
      const { id } = vehicles.getTrueVehicles()[0];
      vehicles.relocate(id, { position: AT.far1 });
      expect(vehicles.getTrueVehicles()[0].position[0]).toBeCloseTo(AT.far1[0], 2);
    }));

  it("serves such a stop nearby, and reports a refused one, in a scenario", async () => {
    const job = (at: number, pickup: string, dropoff: string) => ({
      at,
      action: { type: "create_job", pickup: place(pickup), dropoff: place(dropoff) },
    });
    const { metrics, eventErrors } = await new ScenarioRunner({
      scenario: scenarioSchema.parse({
        name: "stops",
        description: "",
        version: 1,
        duration: 2400,
        events: [job(1, "near1", "m3"), job(2, "m1", "far1")],
      }),
      geojsonPath,
      vehicles: 1,
      seed: 1,
    }).run();
    expect(metrics.jobs).toMatchObject({ total: 1, complete: 1 });
    expect(eventErrors).toHaveLength(1);
    expect(eventErrors[0].error).toContain(`dropoff ${CUT_OFF}`);
  });
});
