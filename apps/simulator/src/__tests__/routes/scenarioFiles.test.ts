import fs from "fs";
import os from "os";
import path from "path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioLibrary } from "../../modules/scenario";
import { createScenarioRoutes } from "../../routes/scenarios";
import type { RouteContext } from "../../routes/types";

const scenario = {
  name: "Night shift",
  duration: 60,
  events: [{ at: 0, action: { type: "clear_incidents" } }],
};

describe("scenario files", () => {
  let root: string;
  let app: express.Express;
  let loadScenarioFromJSON: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "scenario-files-"));
    loadScenarioFromJSON = vi.fn((json) => json);
    app = express();
    app.use(express.json());
    app.use(
      createScenarioRoutes(
        { scenarioManager: { loadScenarioFromJSON } } as unknown as RouteContext,
        {
          scenarios: path.join(root, "scenarios"),
          recordings: path.join(root, "recordings"),
        }
      )
    );
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const save = (body: Record<string, unknown>) => request(app).post("/scenarios/files").send(body);

  it("saves, lists, reads and loads a scenario", async () => {
    const saved = await save({ fileName: "night", scenario });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({
      fileName: "night.json",
      name: "Night shift",
      eventCount: 1,
    });

    expect((await request(app).get("/scenarios")).body).toEqual([saved.body]);

    const read = await request(app).get("/scenarios/files/night.json");
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject(scenario);

    expect((await request(app).post("/scenarios/load/night.json")).status).toBe(200);
    expect(loadScenarioFromJSON).toHaveBeenCalled();
  });

  it("answers 409 rather than replacing a file, and 200 when told to", async () => {
    await save({ fileName: "night", scenario });
    const refused = await save({ fileName: "night", scenario: { ...scenario, name: "Other" } });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("night.json");
    const replaced = await save({
      fileName: "night",
      scenario: { ...scenario, name: "Other" },
      overwrite: true,
    });
    expect(replaced.status).toBe(200);
    expect(replaced.body.name).toBe("Other");
  });

  it("refuses an invalid scenario or an unsafe name", async () => {
    const invalid = await save({ fileName: "x", scenario: { ...scenario, duration: 0 } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.details.join()).toContain("duration");
    expect((await save({ fileName: "../x", scenario })).status).toBe(400);
    expect(fs.existsSync(path.join(root, "x.json"))).toBe(false);
  });

  it.each(["get", "post"] as const)("does not leave the folder on %s", async (method) => {
    fs.writeFileSync(path.join(root, "secret.json"), JSON.stringify(scenario));
    const url = method === "get" ? "/scenarios/files" : "/scenarios/load";
    const res = await request(app)[method](`${url}/..%2Fsecret.json`);
    expect(res.status).toBe(400);
    expect(loadScenarioFromJSON).not.toHaveBeenCalled();
  });

  it("explains why a file cannot be loaded", async () => {
    fs.mkdirSync(path.join(root, "scenarios"));
    fs.writeFileSync(path.join(root, "scenarios", "broken.json"), "{");
    fs.writeFileSync(path.join(root, "scenarios", "invalid.json"), '{"name":"x"}');
    expect((await request(app).post("/scenarios/load/broken.json")).status).toBe(422);
    const invalid = await request(app).post("/scenarios/load/invalid.json");
    expect(invalid.status).toBe(422);
    expect(invalid.body.details.join()).toContain("duration");
  });

  it("describes the scenario format as JSON Schema", async () => {
    const { body } = await request(app).get("/scenarios/schema");
    expect(body.required).toEqual(["name", "duration", "events"]);
    const actions = body.properties.events.items.properties.action.oneOf;
    expect(actions.map((a: any) => a.properties.type.const)).toContain("relocate_vehicle");
    // Defaults make a field optional for whoever writes the file.
    const failures = body.properties.assertions.items.oneOf.find(
      (a: any) => a.properties.type.const === "job_failures"
    );
    expect(failures.required).toEqual(["type"]);
  });

  it("validates a scenario without loading it, saying where each problem is", async () => {
    const good = await request(app).post("/scenarios/validate").send(scenario);
    expect(good.status).toBe(200);
    expect(good.body).toEqual({ valid: true, issues: [], warnings: [] });

    const bad = await request(app)
      .post("/scenarios/validate")
      .send({ ...scenario, events: [{ at: -1, action: { type: "remove_condition", id: "" } }] });
    expect(bad.status).toBe(200);
    expect(bad.body.valid).toBe(false);
    expect(bad.body.issues.map((i: any) => i.path)).toEqual([
      ["events", 0, "at"],
      ["events", 0, "action", "id"],
    ]);
    expect(loadScenarioFromJSON).not.toHaveBeenCalled();
  });

  it("accepts variables but says, wherever a scenario comes in, that they do nothing", async () => {
    const withVariables = { ...scenario, variables: { fleetSize: 10 } };
    const warnings = [
      { path: ["variables"], message: expect.stringContaining("variables have no effect") },
    ];
    const checked = await request(app).post("/scenarios/validate").send(withVariables);
    expect(checked.body).toEqual({ valid: true, issues: [], warnings });
    expect((await save({ fileName: "night", scenario: withVariables })).body).toMatchObject({
      name: "Night shift",
      warnings,
    });
    for (const [url, body] of [
      ["/scenarios/load", withVariables],
      ["/scenarios/load/night.json", undefined],
    ] as const) {
      const loaded = await request(app).post(url).send(body);
      expect(loaded.status).toBe(200);
      expect(loaded.body.warnings).toEqual(warnings);
    }
    const empty = await request(app)
      .post("/scenarios/load")
      .send({ ...scenario, variables: {} });
    expect(empty.body.warnings).toEqual([]);
  });

  it("ships no scenario with something in it that is ignored", () => {
    const shipped = new ScenarioLibrary(path.join(__dirname, "../../../data/scenarios")).list();
    expect(shipped.length).toBeGreaterThan(0);
    for (const { warnings } of shipped) expect(warnings).toEqual([]);
  });

  it("answers 422 for a recording it cannot convert", async () => {
    fs.mkdirSync(path.join(root, "recordings"));
    fs.writeFileSync(path.join(root, "recordings", "bad.ndjson"), "not json");
    const res = await request(app).post("/scenarios/convert").send({ file: "bad.ndjson" });
    expect(res.status).toBe(422);
  });
});
