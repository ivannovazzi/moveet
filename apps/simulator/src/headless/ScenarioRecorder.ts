import fs from "fs";
import { RecordingManager } from "../modules/RecordingManager";
import { wireRecordingEvents } from "../setup/eventWiring";
import type { VehicleDTO } from "../types";
import type { ScenarioRunModules, ScenarioRunObserver } from "./ScenarioRunner";

/**
 * Keyframes repeat every vehicle's whole route (over 1 MB for 30 vehicles) and
 * dominate the file at the live 30 s cadence. This one is uploaded from CI, so
 * it trades a slightly longer seek for a much smaller file.
 */
const KEYFRAME_INTERVAL_MS = 300_000;

export interface ScenarioRecorderOptions {
  /** Where the finished recording goes. */
  path: string;
  stepMs: number;
  seed: number;
}

/**
 * Records a scenario run in the format `ReplayManager` (and so the UI) plays
 * back. The file is written next to its destination as `<path>.partial` and only
 * takes its final name when {@link finish} is told to keep it, so a passing run
 * leaves nothing behind.
 */
export class ScenarioRecorder implements ScenarioRunObserver {
  private readonly recording = new RecordingManager({ keyframeIntervalMs: KEYFRAME_INTERVAL_MS });
  private readonly partialPath: string;
  private vehicleManager: ScenarioRunModules["vehicleManager"] | undefined;
  private last = new Map<string, VehicleDTO>();

  constructor(private readonly options: ScenarioRecorderOptions) {
    this.partialPath = `${options.path}.partial`;
  }

  onStart({ vehicleManager, incidentManager, roadNetwork }: ScenarioRunModules): void {
    this.vehicleManager = vehicleManager;
    const { clock } = vehicleManager;
    const vehicles = vehicleManager.getVehicles();
    this.recording.startRecording(vehicleManager.getOptions(), vehicles.length, this.partialPath, {
      startTime: new Date(clock.now()),
      stepMs: this.options.stepMs,
      seed: this.options.seed,
      clock,
    });
    wireRecordingEvents({
      network: roadNetwork,
      vehicleManager,
      incidentManager,
      recordingManager: this.recording,
    });
    this.capture(vehicles);
  }

  onStep(): void {
    if (this.vehicleManager) this.capture(this.vehicleManager.getVehicles());
  }

  /** Closes the file. Returns its path when kept, undefined when discarded or never started. */
  finish(keep: boolean): string | undefined {
    if (!this.recording.isRecording()) return undefined;
    this.recording.stopRecording();
    if (!keep) {
      fs.rmSync(this.partialPath, { force: true });
      return undefined;
    }
    fs.renameSync(this.partialPath, this.options.path);
    return this.options.path;
  }

  /** Raw recordings skip dedup, so unchanged vehicles are dropped here; keyframes still hold them. */
  private capture(vehicles: VehicleDTO[]): void {
    const changed = vehicles.filter((v) => {
      const prev = this.last.get(v.id);
      this.last.set(v.id, v);
      return (
        prev === undefined ||
        prev.position[0] !== v.position[0] ||
        prev.position[1] !== v.position[1] ||
        prev.speed !== v.speed
      );
    });
    this.recording.captureVehicleSnapshot(changed);
  }
}
