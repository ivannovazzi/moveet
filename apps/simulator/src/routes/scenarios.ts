import { Router } from "express";
import type { Response } from "express";
import fs from "fs";
import path from "path";
import { z } from "zod";
import type {
  RepeatableRunOptions,
  ScenarioIssue,
  ScenarioLoadResponse,
  ScenarioRunList,
  ScenarioStartChoices,
  ScenarioStartOptions,
  ScenarioSummary,
  ScenarioValidation,
} from "@moveet/shared-types";
import type { RouteContext } from "./types";
import { asyncHandler } from "./helpers";
import { validateBody } from "../middleware/validate";
import {
  MemoryScenarioRunStore,
  RepeatableRuns,
  ScenarioLibrary,
  ScenarioLibraryError,
  describeIssues,
  scenarioSchema,
  scenarioWarnings,
  type Scenario,
} from "../modules/scenario";
import { MAX_RUN_VEHICLES, startLiveRun } from "../modules/scenario/liveRun";
import { RUN_STRATEGIES } from "../headless/dispatchArgs";
import { convertRecordingToScenario, parseRecording } from "../modules/scenario/convertRecording";

const SCENARIOS_DIR = path.resolve("data/scenarios");
const RECORDINGS_DIR = path.resolve("recordings");

/**
 * Body limit for scenario routes. A converted recording can hold thousands of
 * dispatches, which is more than express's default 100 KB.
 */
export const SCENARIO_BODY_LIMIT = "5mb";

/** Most runs one list request returns. */
const MAX_RUNS = 500;
const runLimitSchema = z.coerce.number().int().min(1).max(MAX_RUNS).default(100);

const scenarioFileSaveSchema = z.object({
  fileName: z.string(),
  scenario: scenarioSchema,
  overwrite: z.boolean().optional(),
});

const vehiclesSchema = z.number().int().min(0).max(MAX_RUN_VEHICLES).optional();

/** Strict, so that a `seed` for a live run is refused and not ignored. */
const startSchema = z
  .strictObject({
    strategy: z.enum(RUN_STRATEGIES).optional(),
    vehicles: vehiclesSchema,
    speedMultiplier: z.number().positive().optional(),
  })
  .default({});

const repeatableRunSchema = z
  .strictObject({
    strategy: z.enum(RUN_STRATEGIES).optional(),
    vehicles: vehiclesSchema,
    seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .default({});

function summarize(scenario: Scenario): ScenarioSummary {
  return {
    name: scenario.name,
    description: scenario.description,
    duration: scenario.duration,
    eventCount: scenario.events.length,
    assertionCount: scenario.assertions?.length ?? 0,
    ownFleet: scenario.events.some((event) => event.action.type === "spawn_vehicles"),
  };
}

const loadedAnswer = (scenario: Scenario, warnings: ScenarioIssue[]): ScenarioLoadResponse => ({
  status: "loaded",
  scenario: summarize(scenario),
  warnings,
});

const asKey = (key: PropertyKey) => (typeof key === "number" ? key : String(key));

function sendLibraryError(res: Response, error: unknown): void {
  if (!(error instanceof ScenarioLibraryError)) throw error;
  res.status(error.status).json({ error: error.message });
}

/**
 * Routes for scenario management: list, save, load, start, pause, stop, status.
 */
export function createScenarioRoutes(
  ctx: RouteContext,
  dirs = { scenarios: SCENARIOS_DIR, recordings: RECORDINGS_DIR }
): Router {
  const router = Router();
  const { scenarioManager } = ctx;
  const library = new ScenarioLibrary(dirs.scenarios);
  const runs = ctx.scenarioRuns ?? new MemoryScenarioRunStore();
  const repeatableRuns =
    ctx.repeatableRuns ??
    new RepeatableRuns({
      map: () => {
        throw new Error("Repeatable runs are not set up");
      },
    });

  // ─── List available scenario files ────────────────────────────────
  router.get(
    "/scenarios",
    asyncHandler(async (_req, res) => {
      res.json(library.list());
    })
  );

  // ─── Read a scenario file, as written ─────────────────────────────
  router.get(
    "/scenarios/files/:fileName",
    asyncHandler(async (req, res) => {
      try {
        res.json(library.read(req.params.fileName as string));
      } catch (error) {
        sendLibraryError(res, error);
      }
    })
  );

  // ─── Save a scenario to a file ────────────────────────────────────
  router.post(
    "/scenarios/files",
    validateBody(scenarioFileSaveSchema),
    asyncHandler(async (req, res) => {
      const { fileName, scenario, overwrite } = req.body as {
        fileName: string;
        scenario: Scenario;
        overwrite?: boolean;
      };
      try {
        const file = library.save(fileName, scenario, { overwrite });
        res.status(overwrite ? 200 : 201).json(file);
      } catch (error) {
        sendLibraryError(res, error);
      }
    })
  );

  // ─── Scenario format, for editors ─────────────────────────────────
  // `io: "input"` describes what a file may hold, so a field with a default is
  // optional.
  const jsonSchema = z.toJSONSchema(scenarioSchema, { io: "input" });
  router.get("/scenarios/schema", (_req, res) => {
    res.json(jsonSchema);
  });

  router.post("/scenarios/validate", (req, res) => {
    const checked = scenarioSchema.safeParse(req.body);
    const issues = checked.success
      ? []
      : checked.error.issues.map(({ path: at, message }) => ({ path: at.map(asKey), message }));
    const warnings = checked.success ? scenarioWarnings(checked.data) : [];
    res.json({ valid: checked.success, issues, warnings } satisfies ScenarioValidation);
  });

  // ─── Run history ──────────────────────────────────────────────────
  router.get(
    "/scenarios/runs",
    asyncHandler(async (req, res) => {
      const limit = runLimitSchema.safeParse(req.query.limit);
      if (!limit.success) {
        res.status(400).json({ error: `limit must be a whole number from 1 to ${MAX_RUNS}` });
        return;
      }
      res.json({
        persistent: runs.persistent,
        total: runs.count(),
        runs: runs.list(limit.data),
      } satisfies ScenarioRunList);
    })
  );

  router.get(
    "/scenarios/runs/:id",
    asyncHandler(async (req, res) => {
      const run = runs.get(req.params.id as string);
      if (run) res.json(run);
      else res.status(404).json({ error: "Scenario run not found" });
    })
  );

  router.delete(
    "/scenarios/runs/:id",
    asyncHandler(async (req, res) => {
      if (runs.delete(req.params.id as string)) res.status(204).end();
      else res.status(404).json({ error: "Scenario run not found" });
    })
  );

  // ─── Load a scenario from JSON body ───────────────────────────────
  router.post(
    "/scenarios/load",
    validateBody(scenarioSchema),
    asyncHandler(async (req, res) => {
      const scenario = scenarioManager.loadScenarioFromJSON(req.body);
      res.json(loadedAnswer(scenario, scenarioWarnings(req.body)));
    })
  );

  // ─── Load a scenario by filename from data/scenarios/ ─────────────
  router.post(
    "/scenarios/load/:fileName",
    asyncHandler(async (req, res) => {
      const fileName = req.params.fileName as string;
      let json: unknown;
      try {
        json = library.read(fileName);
      } catch (error) {
        sendLibraryError(res, error);
        return;
      }
      const checked = scenarioSchema.safeParse(json);
      if (!checked.success) {
        res.status(422).json({
          error: `${fileName} is not a valid scenario`,
          details: describeIssues(checked.error),
        });
        return;
      }
      const scenario = scenarioManager.loadScenarioFromJSON(checked.data);
      res.json(loadedAnswer(scenario, scenarioWarnings(checked.data)));
    })
  );

  // ─── Start loaded scenario ────────────────────────────────────────
  router.get("/scenarios/start-options", (_req, res) => {
    const { jobManager, vehicleManager } = ctx;
    res.json({
      strategies: RUN_STRATEGIES.filter((name) => name !== "external" || jobManager.hasExternal),
      defaultStrategy: jobManager.defaultStrategy,
      vehicles: vehicleManager.getVehicles().length,
      fleetSource: vehicleManager.adapterSync.isEnabled() ? "adapter" : "simulator",
      maxVehicles: MAX_RUN_VEHICLES,
    } satisfies ScenarioStartChoices);
  });

  router.post(
    "/scenarios/start",
    validateBody(startSchema),
    asyncHandler(async (req, res) => {
      try {
        await startLiveRun(ctx, req.body as ScenarioStartOptions);
        res.json(scenarioManager.getStatus());
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to start scenario";
        res.status(409).json({ error: message });
      }
    })
  );

  // ─── Repeatable run: from a seed, next to the live simulation ─────
  router.get("/scenarios/repeatable-run", (_req, res) => {
    res.json(repeatableRuns.status());
  });

  router.post(
    "/scenarios/repeatable-run",
    validateBody(repeatableRunSchema),
    asyncHandler(async (req, res) => {
      const options = req.body as RepeatableRunOptions;
      const scenario = scenarioManager.getScenario();
      if (!scenario) {
        res.status(409).json({ error: "No scenario loaded" });
        return;
      }
      if (options.strategy === "external" && !ctx.jobManager.hasExternal) {
        res.status(409).json({ error: "No external dispatcher is configured" });
        return;
      }
      try {
        res.status(202).json(repeatableRuns.start(scenario, options));
      } catch (err) {
        res.status(409).json({ error: err instanceof Error ? err.message : String(err) });
      }
    })
  );

  router.delete("/scenarios/repeatable-run", (_req, res) => {
    if (repeatableRuns.cancel()) res.json(repeatableRuns.status());
    else res.status(409).json({ error: "No repeatable run is in progress" });
  });

  // ─── Pause running scenario ───────────────────────────────────────
  router.post(
    "/scenarios/pause",
    asyncHandler(async (_req, res) => {
      try {
        scenarioManager.pause();
        res.json(scenarioManager.getStatus());
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to pause scenario";
        res.status(409).json({ error: message });
      }
    })
  );

  // ─── Resume paused scenario ───────────────────────────────────────
  router.post(
    "/scenarios/resume",
    asyncHandler(async (_req, res) => {
      if (scenarioManager.getStatus().state !== "paused") {
        res.status(409).json({ error: "Scenario is not paused" });
        return;
      }
      scenarioManager.resume();
      res.json(scenarioManager.getStatus());
    })
  );

  // ─── Stop running scenario ────────────────────────────────────────
  router.post(
    "/scenarios/stop",
    asyncHandler(async (_req, res) => {
      try {
        scenarioManager.stop();
        res.json(scenarioManager.getStatus());
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to stop scenario";
        res.status(409).json({ error: message });
      }
    })
  );

  // ─── Get current scenario status ──────────────────────────────────
  router.get(
    "/scenarios/status",
    asyncHandler(async (_req, res) => {
      res.json(scenarioManager.getStatus());
    })
  );

  // ─── Convert a recording into a scenario ───────────────────────────
  router.post(
    "/scenarios/convert",
    asyncHandler(async (req, res) => {
      const { file, name, description } = req.body as {
        file?: string;
        name?: string;
        description?: string;
      };

      if (!file || typeof file !== "string") {
        res.status(400).json({ error: "'file' is required and must be a string" });
        return;
      }

      // Prevent directory traversal
      const sanitized = path.basename(file);
      const filePath = path.join(dirs.recordings, sanitized);

      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: `Recording file not found: ${sanitized}` });
        return;
      }

      const raw = fs.readFileSync(filePath, "utf-8");
      let converted: Scenario;
      try {
        const { header, events } = parseRecording(raw);
        converted = convertRecordingToScenario(header, events, { name, description });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        res.status(422).json({ error: `${sanitized} is not a readable recording: ${reason}` });
        return;
      }
      const checked = scenarioSchema.safeParse(converted);
      if (!checked.success) {
        res.status(422).json({
          error: `${sanitized} does not convert to a valid scenario`,
          details: describeIssues(checked.error),
        });
        return;
      }

      res.json(checked.data);
    })
  );

  return router;
}
