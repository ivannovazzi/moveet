import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { RecordingManager } from "../modules/RecordingManager";
import { ReplayManager } from "../modules/ReplayManager";
import { SimulationClock } from "../modules/SimulationClock";
import type { StartOptions, VehicleDTO, VehicleSnapshot } from "../types";

const START = new Date("2026-05-25T00:00:00.000Z");
let dir: string;
let file: string;
let replay: ReplayManager;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-replay-names-"));
  file = path.join(dir, "recording.ndjson");
  replay = new ReplayManager();
});

afterEach(() => {
  replay.stopReplay();
  fs.rmSync(dir, { recursive: true, force: true });
});

const vehicle = (lat: number): VehicleDTO => ({
  id: "v1",
  name: "Truck 1",
  type: "truck",
  position: [lat, 36.8],
  speed: 40,
  heading: 90,
});

/** Ten seconds of driving, one snapshot a second, a keyframe every four. */
function record(): void {
  const clock = new SimulationClock();
  clock.setTime(START);
  const recording = new RecordingManager({ keyframeIntervalMs: 4000 });
  recording.startRecording({} as StartOptions, 1, file, { startTime: START, stepMs: 1000, clock });
  for (let step = 1; step <= 10; step++) {
    clock.tick(1000);
    recording.captureVehicleSnapshot([vehicle(1 + step * 0.01)]);
  }
  recording.stopRecording();
}

/** The vehicle as a client gets it when playback is moved to `ms`. */
function vehicleAt(ms: number): VehicleSnapshot {
  const seen = vi.fn();
  replay.on("vehicle", seen);
  replay.seekTo(ms);
  replay.off("vehicle", seen);
  expect(seen).toHaveBeenCalledOnce();
  return seen.mock.calls[0][0].vehicles[0];
}

describe("vehicle names in a replay", () => {
  it.each([
    ["before the first keyframe", 2000],
    ["from a keyframe", 8000],
  ])("are there wherever playback starts: %s", async (_where, ms) => {
    record();
    await replay.loadRecording(file);
    expect(replay.getKeyframeCount()).toBeGreaterThan(0);
    expect(vehicleAt(ms)).toMatchObject({ id: "v1", name: "Truck 1", type: "truck" });
  });

  it("are not made up for a recording that has none", async () => {
    record();
    const old = fs.readFileSync(file, "utf-8").replaceAll('"name":"Truck 1","type":"truck",', "");
    expect(old).not.toContain("Truck 1");
    fs.writeFileSync(file, old);
    await replay.loadRecording(file);
    const seen = vehicleAt(8000);
    expect(seen.id).toBe("v1");
    expect(seen).not.toHaveProperty("name");
    expect(seen).not.toHaveProperty("type");
  });
});
