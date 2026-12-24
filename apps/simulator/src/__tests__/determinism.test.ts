import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { HeadlessRunner } from "../headless/HeadlessRunner";
import { ScenarioRunner, type ScenarioRunObserver } from "../headless/ScenarioRunner";
import type { PathfindingWorkerFactory } from "../modules/PathfindingPool";
import { createPathfindingWorker } from "../modules/PathfindingPool";
import { RoadNetwork } from "../modules/RoadNetwork";
import { scenarioSchema } from "../modules/scenario/types";

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");
const PICKUP = { lat: 45.5, lng: -73.57 };
const DROPOFF = { lat: 45.504, lng: -73.564 };

/**
 * Real workers whose replies are held back by a varying wall-clock delay, so
 * they come back late and out of order: what a loaded machine does.
 */
let delayedReplies = 0;
const delayedWorkers: PathfindingWorkerFactory = (init) => {
  const worker = createPathfindingWorker(init);
  let replies = 0;
  const emit = worker.emit.bind(worker);
  worker.emit = ((event: string, ...args: unknown[]) => {
    if (event !== "message") return emit(event as "message", ...(args as [unknown]));
    delayedReplies++;
    setTimeout(() => emit("message", args[0]), [13, 1, 7, 0, 4][replies++ % 5]);
    return true;
  }) as typeof worker.emit;
  return worker;
};

const scenario = scenarioSchema.parse({
  name: "determinism",
  duration: 400,
  events: [
    { at: 2, action: { type: "spawn_vehicles", count: 4 } },
    {
      at: 5,
      action: { type: "create_job", pickup: PICKUP, dropoff: DROPOFF, strategy: "best_eta" },
    },
    {
      at: 12,
      action: {
        type: "create_incident",
        position: { lat: 45.502, lng: -73.567 },
        incidentType: "closure",
        duration: 30,
      },
    },
    { at: 20, action: { type: "set_weather", condition: "snow" } },
    { at: 25, action: { type: "create_job", pickup: DROPOFF, dropoff: PICKUP } },
    // Waits behind the first job: its message names the other job's reference.
    {
      at: 26,
      action: { type: "create_job", pickup: DROPOFF, dropoff: PICKUP, vehicleId: "0" },
    },
    {
      at: 27,
      action: { type: "create_job", pickup: DROPOFF, dropoff: PICKUP, vehicleId: "0" },
    },
  ],
  assertions: [{ type: "all_jobs_completed" }],
});

const tmpFiles: string[] = [];

afterEach(() => {
  for (const file of tmpFiles.splice(0)) fs.rmSync(file, { force: true });
});

async function runReport(createWorker?: PathfindingWorkerFactory): Promise<string> {
  const report = await new ScenarioRunner({
    scenario,
    geojsonPath: FIXTURE_PATH,
    vehicles: 12,
    seed: 7,
    createWorker,
  }).run();
  return JSON.stringify(report);
}

async function runRecording(createWorker?: PathfindingWorkerFactory): Promise<string> {
  const out = path.join(os.tmpdir(), `determinism-${process.pid}-${tmpFiles.length}.ndjson`);
  tmpFiles.push(out);
  await new HeadlessRunner({
    geojsonPath: FIXTURE_PATH,
    useSource: false,
    vehicles: 12,
    simStart: new Date("2026-05-25T00:00:00.000Z"),
    stepMs: 1000,
    totalSimMs: 90_000,
    out,
    seed: 7,
    createWorker,
  }).run();
  return fs.readFileSync(out, "utf-8");
}

describe("seeded runs", () => {
  it("write a byte-identical report when the workers are slow and reply out of order", async () => {
    const normal = await runReport();
    delayedReplies = 0;
    const delayed = await runReport(delayedWorkers);

    expect(delayedReplies).toBeGreaterThan(20);
    expect(delayed).toBe(normal);
    // The run has to exercise what it compares.
    expect(JSON.parse(normal).routing.routed).toBeGreaterThan(20);
    expect(JSON.parse(normal).metrics.jobs.complete).toBeGreaterThan(0);
  });

  it("grade the same when an observer paces them in real time and draws random numbers", async () => {
    const short = { ...scenario, duration: 60 };
    const run = async (observers?: ScenarioRunObserver[]) =>
      JSON.stringify(
        await new ScenarioRunner({
          scenario: short,
          geojsonPath: FIXTURE_PATH,
          vehicles: 12,
          seed: 7,
          observers,
        }).run()
      );
    const seen: number[] = [];
    // 60 steps of 30 ms: longer than the job sweep's period, had it been wall time.
    const paced = await run([
      {
        onStart: ({ vehicleManager }) => {
          expect(vehicleManager.getVehicles()).toHaveLength(12);
          Math.random();
        },
        onStep: async (simMs) => {
          seen.push(simMs);
          Math.random();
          await new Promise((resolve) => setTimeout(resolve, 30));
        },
      },
    ]);
    expect(paced).toBe(await run());
    expect(seen).toHaveLength(60);
    expect(seen[59]).toBe(60_000);
  });

  it("give roads and places without an id the same one on every load", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-ids-"));
    const file = path.join(dir, "network.geojson");
    const network = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));
    for (const feature of network.features) {
      delete feature.id;
      delete feature.properties?.id;
      delete feature.properties?.["@id"];
    }
    network.features.push({
      type: "Feature",
      properties: { amenity: "hospital" },
      geometry: { type: "Point", coordinates: network.features[0].geometry.coordinates[0] },
    });
    fs.writeFileSync(file, JSON.stringify(network));
    const ids = () => {
      const loaded = new RoadNetwork(file);
      const streets = loaded.getFeatures().features.map((f) => f.properties?.streetId);
      return { streets, pois: loaded.getAllPOIs().map((poi) => poi.id) };
    };
    const first = ids();
    expect(ids()).toEqual(first);
    expect(new Set(first.streets).size).toBe(first.streets.length);
    fs.rmSync(dir, { recursive: true });
  });

  it("write a byte-identical recording when the workers are slow and reply out of order", async () => {
    const normal = await runRecording();
    const delayed = await runRecording(delayedWorkers);

    expect(delayed).toBe(normal);
  });

  it("do not disturb each other when two run at once in one process", async () => {
    const alone = await runReport();
    const originalRandom = Math.random;
    const [first, second, recording] = await Promise.all([
      runReport(),
      runReport(delayedWorkers),
      runRecording(),
    ]);

    expect(first).toBe(alone);
    expect(second).toBe(alone);
    expect(recording).toBe(await runRecording());
    expect(Math.random).toBe(originalRandom);
  });
});
