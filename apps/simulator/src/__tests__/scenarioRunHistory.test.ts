import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScenarioRunRecord } from "@moveet/shared-types";
import { StateStore } from "../modules/StateStore";
import {
  MemoryScenarioRunStore,
  SqliteScenarioRunStore,
  type ScenarioRunStore,
} from "../modules/scenario";
import { createScenarioRoutes } from "../routes/scenarios";
import type { RouteContext } from "../routes/types";

const record = (id: string, patch: Partial<ScenarioRunRecord> = {}): ScenarioRunRecord => ({
  id,
  scenario: { name: "Night", duration: 60, eventCount: 2, assertionCount: 1 },
  seed: null,
  map: "demo",
  startedAt: `2026-05-01T10:00:0${id}.000Z`,
  endedAt: "2026-05-01T10:01:00.000Z",
  outcome: "completed",
  verdict: "passed",
  assertionsPassed: 1,
  eventErrorCount: 0,
  eventsExecuted: 2,
  elapsedSeconds: 60,
  metrics: {
    simSeconds: 60,
    jobs: {
      total: 0,
      complete: 0,
      failed: 0,
      cancelled: 0,
      unfinished: 0,
      slaBreached: 0,
      etaToPickupSeconds: [],
      etaToDropoffSeconds: [],
      errors: [],
    },
    vehicles: { count: 1, avgSpeedKph: 20, totalDistanceKm: 1, maxIdleSecondsById: { a: 3 } },
  },
  assertions: [
    { type: "job_failures", label: "failed jobs", state: "passed", expected: "<= 0", actual: "0" },
  ],
  eventErrors: [],
  routing: { failed: 0 },
  ...patch,
});

describe.each(["sqlite", "memory"] as const)("scenario run history (%s)", (kind) => {
  let db: StateStore | undefined;
  let store: ScenarioRunStore;
  let app: express.Express;

  beforeEach(() => {
    db = kind === "sqlite" ? new StateStore(":memory:") : undefined;
    store = db ? new SqliteScenarioRunStore(db) : new MemoryScenarioRunStore();
    app = express();
    app.use(createScenarioRoutes({ scenarioRuns: store } as unknown as RouteContext));
  });

  afterEach(() => db?.close());

  it("lists summaries, newest first, and says whether they outlive a restart", async () => {
    store.save(record("1"));
    store.save(record("2", { seed: 42, verdict: "failed" }));
    const { body } = await request(app).get("/scenarios/runs");
    expect(body.persistent).toBe(kind === "sqlite");
    expect(body.total).toBe(2);
    expect(body.runs.map((r: { id: string }) => r.id)).toEqual(["2", "1"]);
    expect(body.runs[0]).toMatchObject({ seed: 42, verdict: "failed", map: "demo" });
    expect(body.runs[0]).not.toHaveProperty("metrics");
    expect(body.runs[0]).not.toHaveProperty("routing");
  });

  it("limits the list and rejects a nonsense limit", async () => {
    for (const id of ["1", "2", "3"]) store.save(record(id));
    const { body } = await request(app).get("/scenarios/runs?limit=2");
    expect(body.runs).toHaveLength(2);
    expect(body.total).toBe(3);
    expect((await request(app).get("/scenarios/runs?limit=0")).status).toBe(400);
    expect((await request(app).get("/scenarios/runs?limit=x")).status).toBe(400);
  });

  it("returns a run in full, and 404 for one it does not have", async () => {
    store.save(record("1"));
    const found = await request(app).get("/scenarios/runs/1");
    expect(found.body).toEqual(record("1"));
    expect((await request(app).get("/scenarios/runs/9")).status).toBe(404);
  });

  it("deletes a run once", async () => {
    store.save(record("1"));
    expect((await request(app).delete("/scenarios/runs/1")).status).toBe(204);
    expect((await request(app).delete("/scenarios/runs/1")).status).toBe(404);
    expect((await request(app).get("/scenarios/runs")).body.runs).toEqual([]);
  });
});

describe("SqliteScenarioRunStore", () => {
  const ids = (db: StateStore) => new SqliteScenarioRunStore(db).list(10).map((r) => r.id);

  it("keeps only the newest runs", () => {
    const db = new StateStore(":memory:");
    const store = new SqliteScenarioRunStore(db, 2);
    for (const id of ["1", "2", "3"]) store.save(record(id));
    expect(ids(db)).toEqual(["3", "2"]);
    expect(store.count()).toBe(2);
    expect(store.get("1")).toBeUndefined();
    db.close();
  });

  it("applies a lowered cap to what is already stored, by start time and not by insertion", () => {
    const db = new StateStore(":memory:");
    const before = new SqliteScenarioRunStore(db, 10);
    for (const id of ["4", "1", "3", "2"]) before.save(record(id));
    new SqliteScenarioRunStore(db, 2).save(record("5"));
    expect(ids(db)).toEqual(["5", "4"]);
    db.close();
  });
});

describe("MemoryScenarioRunStore", () => {
  it("drops the oldest run beyond its capacity", () => {
    const store = new MemoryScenarioRunStore(2);
    for (const id of ["1", "2", "3"]) store.save(record(id));
    expect(store.list(10).map((r) => r.id)).toEqual(["3", "2"]);
    expect(store.get("1")).toBeUndefined();
  });
});
