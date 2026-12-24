import type { IncidentManager } from "../modules/IncidentManager";
import type { PathfindingWorkerFactory } from "../modules/PathfindingPool";
import { RecordingManager } from "../modules/RecordingManager";
import { Simulation } from "../simulation/Simulation";
import { config } from "../utils/config";
import { createLogger } from "../utils/logger";
import type { RecordingMetadata, VehicleSnapshot } from "../types";

const log = createLogger("headless");

/** Number of sim steps between progress reports. */
const DEFAULT_CHUNK_STEPS = 200;

export interface HeadlessRunnerOptions {
  /** Path to the GeoJSON road network. */
  geojsonPath: string;
  /** Number of synthetic vehicles to seed. */
  vehicles: number;
  /** Absolute, historical start of the simulated window. */
  simStart: Date;
  /** Simulated milliseconds advanced per step. */
  stepMs: number;
  /** Total simulated milliseconds to generate (steps = totalSimMs / stepMs). */
  totalSimMs: number;
  /** Output NDJSON path (inside the recordings/ dir). */
  out: string;
  /** RNG seed: the same seed and input write a byte-identical recording. */
  seed: number;
  /** Steps between progress reports. */
  chunkSteps?: number;
  /**
   * Load vehicles from the configured external source (adapter) instead of
   * seeding synthetic ones — so generated vehicles carry their real ids and GPS
   * device metadata (`metadata.devices`). Defaults to true when `config.adapterURL`
   * is set (i.e. the simulator is wired to a source), false otherwise.
   */
  useSource?: boolean;
  /** Starts the pathfinding workers; tests replace it. */
  createWorker?: PathfindingWorkerFactory;
}

/** Progress callback fired roughly once per processed chunk. */
export type HeadlessProgress = (step: number, totalSteps: number) => void;

/**
 * Headless fast-forward generator.
 *
 * Builds a {@link Simulation} with N synthetic vehicles (or the configured
 * source's real ones), starts its clock at an absolute historical `simStart`,
 * then advances it a fixed `stepMs` at a time, waiting after every step for the
 * routes that step asked for.
 *
 * Output reuses the EXISTING RecordingManager NDJSON format (header +
 * relative-offset `vehicle` events) in RAW mode: timestamps are
 * sim-clock-relative, there is no position dedup, and the header is back-dated
 * to `simStart`. The generated file is therefore a first-class entry in the
 * existing `/recordings` list and replays in the map for free.
 */
export class HeadlessRunner {
  /**
   * The run's incidents, on its simulated clock. Exposed for callers that want
   * to add some while it runs.
   */
  public incidentManager?: IncidentManager;

  constructor(private readonly opts: HeadlessRunnerOptions) {}

  /** Total number of steps this run will produce. */
  get totalSteps(): number {
    return Math.floor(this.opts.totalSimMs / this.opts.stepMs);
  }

  /**
   * Runs the fast-forward generation, writing a back-dated NDJSON recording via
   * RecordingManager raw mode. Yields to the event loop after every step so a
   * long generation does not block the server. Resolves with the resulting
   * {@link RecordingMetadata} (ready to insert into stateStore exactly like a
   * normal recording).
   *
   * @param onProgress - Optional progress callback (step, totalSteps).
   */
  async run(onProgress?: HeadlessProgress): Promise<RecordingMetadata> {
    const { geojsonPath, vehicles, simStart, stepMs, totalSimMs, out, seed } = this.opts;

    if (stepMs <= 0) throw new Error("stepMs must be > 0");
    if (totalSimMs <= 0) throw new Error("totalSimMs must be > 0");

    const steps = this.totalSteps;
    const chunkSteps = this.opts.chunkSteps ?? DEFAULT_CHUNK_STEPS;

    // Vehicle origin: mirror the simulator's configured source. When an adapter
    // URL is set we load the real fleet (real ids + GPS metadata.devices) the
    // way the live sim does; otherwise exactly `vehicles` synthetic ones.
    const useSource = this.opts.useSource ?? !!config.adapterURL;
    const recordingManager = new RecordingManager();
    const simulation = new Simulation({
      geojsonPath,
      seed,
      startTime: simStart,
      // The window is authored in local time, like the live clock.
      utc: false,
      config: useSource ? {} : { vehicleCount: vehicles, vehicleTypes: undefined, adapterURL: "" },
      createWorker: this.opts.createWorker,
    });

    try {
      const { vehicles: vehicleManager, clock } = simulation;
      this.incidentManager = simulation.incidents;

      // Load the real fleet from the configured source (ids + metadata.devices),
      // assigning each a route so it moves — same path as the live sim. The
      // requested `vehicles` count caps the fleet subset (0 = whole fleet).
      if (useSource) {
        await vehicleManager.initFromAdapter(vehicles > 0 ? vehicles : undefined);
      }
      await simulation.ready();

      const actualVehicleCount = vehicleManager.getVehicles().length;
      // Real GPS device mapping (vehicleId → { devices: [...] }), recorded once
      // in the header so replay/emit fans out to the real device ids.
      const vehicleMeta = vehicleManager.getVehicleMetadata();

      recordingManager.startRecording(vehicleManager.getOptions(), actualVehicleCount, out, {
        startTime: simStart,
        stepMs,
        seed,
        vehicleMeta,
        clock,
      });

      log.info(
        `Generating ${steps} steps (${totalSimMs}ms @ ${stepMs}ms) for ${actualVehicleCount} ` +
          `vehicles (${useSource ? "from source" : "synthetic"}, ${Object.keys(vehicleMeta).length} ` +
          `with device metadata) from ${simStart.toISOString()} → ${out}`
      );

      let i = 0;
      while (i < steps) {
        const end = Math.min(i + chunkSteps, steps);
        for (; i < end; i++) {
          await simulation.advance(stepMs);
          recordingManager.captureVehicleSnapshot(vehicleManager.getVehicles());
          const failure = recordingManager.getFailure();
          if (failure) throw new Error(failure);
        }
        onProgress?.(i, steps);
      }

      const metadata = recordingManager.stopRecording();
      const { failed, requested, lastError } = vehicleManager.routeManager.getRoutingStats();
      if (failed > 0) {
        log.error(`${failed} of ${requested} route searches failed: ${lastError}`);
      }
      onProgress?.(steps, steps);
      log.info(`Done: wrote ${steps} steps (${metadata.eventCount} events) to ${out}`);
      return metadata;
    } finally {
      if (recordingManager.isRecording()) {
        try {
          recordingManager.stopRecording();
        } catch {
          // already stopped / never started
        }
      }
      await simulation.dispose();
    }
  }
}

/** Re-exported for clarity; the snapshot shape written per `vehicle` event. */
export type { VehicleSnapshot };
