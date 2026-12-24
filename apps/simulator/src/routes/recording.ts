import { Router } from "express";
import fs from "fs";
import path from "path";
import type { RecordingFile } from "@moveet/shared-types";
import { GENERATED_RECORDING_PREFIX } from "../constants";
import type { RecordingRow } from "../modules/StateStore";
import type { RouteContext } from "./types";
import { asyncHandler } from "./helpers";

/** Default sim ms advanced per step when a request omits `stepMs`. */
const DEFAULT_STEP_MS = 1000;

/** What GET /recordings says of a file, wherever the listing comes from. */
function describeFile(
  filePath: string,
  fileSize: number,
  modifiedAt: string,
  indexed: Partial<RecordingFile> = {}
): RecordingFile {
  const fileName = path.basename(filePath);
  return {
    ...indexed,
    fileName,
    filePath,
    fileSize,
    modifiedAt,
    generated: fileName.startsWith(GENERATED_RECORDING_PREFIX),
  };
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** SQLite's `datetime('now')` is UTC without saying so. */
const toIso = (sqlite: string) => new Date(`${sqlite.replace(" ", "T")}Z`).toISOString();

/** The fields of a recording only the database knows. */
const indexedFields = (row: RecordingRow) => ({
  id: row.id,
  duration: row.duration,
  eventCount: row.event_count,
  vehicleCount: row.vehicle_count,
  startTime: row.start_time,
  createdAt: toIso(row.created_at),
});

/**
 * Routes for recording management: start, stop, list, get, delete, generate,
 * download recordings.
 */
export function createRecordingRoutes(ctx: RouteContext): Router {
  const router = Router();
  const { recordingManager, simulationController, generationManager, stateStore } = ctx;

  router.post(
    "/recording/start",
    asyncHandler(async (_req, res) => {
      if (recordingManager.isRecording()) {
        res.status(409).json({ error: "Recording already in progress" });
        return;
      }
      const options = simulationController.getOptions();
      const vehicleCount = simulationController.getVehicles().length;
      try {
        const filePath = recordingManager.startRecording(options, vehicleCount);
        res.json({ status: "recording", filePath });
      } catch (error) {
        res.status(500).json({ error: `Recording could not start: ${reasonOf(error)}` });
      }
    })
  );

  router.post(
    "/recording/stop",
    asyncHandler(async (_req, res) => {
      if (!recordingManager.isRecording()) {
        res.status(409).json({ error: "No recording in progress" });
        return;
      }
      try {
        res.json(recordingManager.stopRecording());
      } catch (error) {
        res.status(500).json({ error: reasonOf(error) });
      }
    })
  );

  router.get("/recording/status", (_req, res) => {
    const error = recordingManager.getFailure();
    res.json({ recording: recordingManager.isRecording(), ...(error && { error }) });
  });

  router.get(
    "/recordings",
    asyncHandler(async (_req, res) => {
      // Prefer SQLite index when persistence is available
      if (stateStore) {
        const files = stateStore.getRecordings().map((row) => {
          const indexed = indexedFields(row);
          return describeFile(row.file_path, row.file_size, indexed.createdAt, indexed);
        });
        res.json(files);
        return;
      }

      // Filesystem fallback
      const dir = "recordings";
      if (!fs.existsSync(dir)) {
        res.json([]);
        return;
      }
      const files = fs.readdirSync(dir);
      const result = files.map((fileName) => {
        const filePath = path.join(dir, fileName);
        const stat = fs.statSync(filePath);
        return describeFile(filePath, stat.size, stat.mtime.toISOString());
      });
      res.json(result);
    })
  );

  router.get(
    "/recordings/:id",
    asyncHandler(async (req, res) => {
      if (!stateStore) {
        res.status(501).json({ error: "Persistence not enabled" });
        return;
      }

      const id = Number(req.params.id);
      if (Number.isNaN(id)) {
        res.status(400).json({ error: "Invalid recording id" });
        return;
      }

      const row = stateStore.getRecording(id);
      if (!row) {
        res.status(404).json({ error: "Recording not found" });
        return;
      }

      res.json({ ...indexedFields(row), filePath: row.file_path, fileSize: row.file_size });
    })
  );

  router.delete(
    "/recordings/:id",
    asyncHandler(async (req, res) => {
      if (!stateStore) {
        res.status(501).json({ error: "Persistence not enabled" });
        return;
      }

      const id = Number(req.params.id);
      if (Number.isNaN(id)) {
        res.status(400).json({ error: "Invalid recording id" });
        return;
      }

      const filePath = stateStore.deleteRecording(id);
      if (!filePath) {
        res.status(404).json({ error: "Recording not found" });
        return;
      }

      // Remove the recording file from disk
      try {
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch {
        // File may already be gone — metadata is still cleaned up
      }

      res.json({ deleted: true, id, filePath });
    })
  );

  // ─── Headless historical generation ─────────────────────────────────

  router.post(
    "/recording/generate",
    asyncHandler(async (req, res) => {
      if (generationManager.isRunning()) {
        res.status(409).json({ error: "A generation job is already running" });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;

      const startTime = new Date(String(body.startTime));
      if (Number.isNaN(startTime.getTime())) {
        res.status(400).json({ error: "startTime must be a valid ISO date" });
        return;
      }

      const vehicleCount = Number(body.vehicleCount);
      if (!Number.isInteger(vehicleCount) || vehicleCount <= 0) {
        res.status(400).json({ error: "vehicleCount must be a positive integer" });
        return;
      }

      const stepMs = body.stepMs !== undefined ? Number(body.stepMs) : DEFAULT_STEP_MS;
      if (!Number.isFinite(stepMs) || stepMs <= 0) {
        res.status(400).json({ error: "stepMs must be a positive number" });
        return;
      }

      const hours = body.hours !== undefined ? Number(body.hours) : undefined;
      const steps = body.steps !== undefined ? Number(body.steps) : undefined;
      if (hours !== undefined && (!Number.isFinite(hours) || hours <= 0)) {
        res.status(400).json({ error: "hours must be a positive number" });
        return;
      }
      if (steps !== undefined && (!Number.isInteger(steps) || steps <= 0)) {
        res.status(400).json({ error: "steps must be a positive integer" });
        return;
      }
      if (hours === undefined && steps === undefined) {
        res.status(400).json({ error: "Provide either hours or steps" });
        return;
      }

      const seed = body.seed !== undefined ? Number(body.seed) : undefined;
      if (seed !== undefined && !Number.isFinite(seed)) {
        res.status(400).json({ error: "seed must be a number" });
        return;
      }

      const jobId = generationManager.start({
        startTime,
        hours,
        steps,
        vehicleCount,
        stepMs,
        seed,
      });

      if (!jobId) {
        // Lost a race against another start — treat as conflict.
        res.status(409).json({ error: "A generation job is already running" });
        return;
      }

      res.status(202).json({ status: "generating", jobId });
    })
  );

  router.get(
    "/recording/generate/status",
    asyncHandler(async (_req, res) => {
      res.json(generationManager.getStatus());
    })
  );

  router.get(
    "/recordings/:id/download",
    asyncHandler(async (req, res) => {
      if (!stateStore) {
        res.status(501).json({ error: "Persistence not enabled" });
        return;
      }

      const id = Number(req.params.id);
      if (Number.isNaN(id)) {
        res.status(400).json({ error: "Invalid recording id" });
        return;
      }

      const row = stateStore.getRecording(id);
      if (!row) {
        res.status(404).json({ error: "Recording not found" });
        return;
      }

      // Guard against path traversal: the stored file_path must resolve within
      // the recordings/ directory (mirrors the replay route's check).
      const recordingsDir = path.resolve("recordings");
      const filePath = path.resolve(row.file_path);
      if (filePath !== recordingsDir && !filePath.startsWith(recordingsDir + path.sep)) {
        res.status(400).json({ error: "Invalid file path" });
        return;
      }

      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: "Recording file not found" });
        return;
      }

      res.setHeader("Content-Type", "application/x-ndjson");
      res.setHeader("Content-Disposition", `attachment; filename="${path.basename(filePath)}"`);

      const stream = fs.createReadStream(filePath);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.status(500).json({ error: "Failed to read recording" });
        } else {
          res.end();
        }
      });
      stream.pipe(res);
    })
  );

  return router;
}
