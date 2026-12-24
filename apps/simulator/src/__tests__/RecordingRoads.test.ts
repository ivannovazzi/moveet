import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { RecordingManager, type RecordingFailure } from "../modules/RecordingManager";
import { ReplayManager } from "../modules/ReplayManager";
import { SimulationClock } from "../modules/SimulationClock";
import type { StartOptions, VehicleDTO } from "../types";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const START = new Date("2026-05-25T00:00:00.000Z");
const options = {} as StartOptions;

let dir: string;
let file: string;
let recorder: RecordingManager;
let clock: SimulationClock;
const replays: ReplayManager[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-roads-"));
  file = path.join(dir, "run.ndjson");
  recorder = new RecordingManager({ keyframeIntervalMs: 5000 });
  clock = new SimulationClock();
  clock.setTime(START);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const replay of replays.splice(0)) replay.stopReplay();
  if (recorder.isRecording()) recorder.stopRecording();
  fs.rmSync(dir, { recursive: true, force: true });
});

const start = () =>
  recorder.startRecording(options, 3, file, { startTime: START, stepMs: 1000, clock });

const road = (n: number) => ({ id: `road-${n}`, start: { id: `${n}` }, end: { id: `${n + 1}` } });
const roads = Array.from({ length: 20 }, (_, n) => road(n));

const direction = (vehicleId: string, from: number, to: number) => ({
  vehicleId,
  route: { edges: roads.slice(from, to), distance: to - from },
});

const vehicle = (id: string, lat: number, name = `Vehicle ${id}`): VehicleDTO => ({
  id,
  name,
  type: "car",
  position: [lat, 36],
  speed: 45,
  heading: 90,
});

const lines = () =>
  fs
    .readFileSync(file, "utf-8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

/** Everything a seek to `at` sends, in order. */
async function seek(at: number, inMemoryBytes?: number): Promise<unknown[]> {
  const replay = new ReplayManager(inMemoryBytes);
  replays.push(replay);
  await replay.loadRecording(file);
  const sent: unknown[] = [];
  for (const channel of ["vehicle", "direction", "incident:created", "heatzones"] as const) {
    replay.on(channel, (data) => sent.push([channel, data]));
  }
  replay.seekTo(at);
  return structuredClone(sent);
}

function recordRun(): void {
  start();
  for (let step = 0; step < 18; step++) {
    recorder.captureVehicleSnapshot([
      vehicle("a", step),
      vehicle("b", 1, step < 7 ? "Before" : "After"),
    ]);
    if (step % 4 === 0) recorder.recordEvent("direction", direction("a", step, step + 3));
    if (step === 2) recorder.recordEvent("direction", direction("b", 0, 9));
    if (step === 9) {
      recorder.recordEvent("vehicle:rerouted", { vehicleId: "b", newRoute: { edges: roads } });
    }
    if (step === 13) recorder.recordEvent("route:completed", { vehicleId: "b" });
    clock.tick(1000);
  }
  recorder.stopRecording();
}

describe("roads in a recording", () => {
  it("writes each road once and no route in the keyframes", () => {
    start();
    for (let i = 0; i < 100; i++) recorder.recordEvent("direction", direction(`v${i}`, 0, 20));
    clock.tick(6000);
    recorder.recordEvent("waypoint", {});
    expect(recorder.stopRecording().eventCount).toBe(101);

    expect(fs.readFileSync(file, "utf-8").match(/"road-7"/g)).toHaveLength(1);
    const keyframe = lines().find(({ type }) => type === "keyframe");
    expect(keyframe.state.directions).toHaveLength(100);
    expect(keyframe.state.directions[42]).toEqual({ vehicleId: "v42", event: 42 });
  });

  it.each([
    ["memory", undefined],
    ["the file", 0],
  ])("plays routes back as they were recorded, from %s", async (_, inMemoryBytes) => {
    recordRun();
    const replay = new ReplayManager(inMemoryBytes);
    replays.push(replay);
    const directions: unknown[] = [];
    const reroutes: unknown[] = [];
    replay.on("direction", (data) => directions.push(data));
    replay.on("vehicle:rerouted", (data) => reroutes.push(data));
    await replay.loadRecording(file);
    const over = new Promise<void>((resolve) => replay.on("replayEnd", resolve));
    replay.startReplay(10_000);
    await over;

    expect(directions).toEqual([
      direction("a", 0, 3),
      direction("b", 0, 9),
      ...[4, 8, 12, 16].map((n) => direction("a", n, n + 3)),
    ]);
    expect(reroutes).toEqual([{ vehicleId: "b", newRoute: { edges: roads } }]);
  });

  it("plays everything that is due without a timer for each event", async () => {
    start();
    for (let i = 0; i < 500; i++) recorder.recordEvent("waypoint", { i });
    recorder.stopRecording();
    const replay = new ReplayManager();
    replays.push(replay);
    const waypoint = vi.fn();
    replay.on("waypoint:reached", waypoint);
    await replay.loadRecording(file);
    vi.useFakeTimers();
    replay.startReplay();
    vi.advanceTimersToNextTimer();
    vi.useRealTimers();
    expect(waypoint).toHaveBeenCalledTimes(500);
  });

  it("closes the file and the replay when the recording cannot be read further", async () => {
    recordRun();
    const replay = new ReplayManager(0);
    replays.push(replay);
    await replay.loadRecording(file);
    const over = new Promise<void>((resolve) => replay.on("replayEnd", resolve));
    vi.spyOn(fs, "readSync").mockImplementation(() => {
      throw new Error("EIO: i/o error, read");
    });
    replay.startReplay();
    await over;
    expect(replay.getStatus().progress).toBe(0);
  });

  it("seeks to the same state from the file as from memory", async () => {
    recordRun();
    for (let at = 0; at <= 17_000; at += 1000) {
      expect(await seek(at, 0)).toEqual(await seek(at));
    }
    expect(await seek(3000, 0)).toContainEqual([
      "vehicle",
      { vehicles: [expect.anything(), expect.objectContaining({ id: "b", name: "Before" })] },
    ]);
    expect(await seek(12_000, 0)).toContainEqual(["direction", direction("b", 0, 9)]);
  });

  it("replays a version 1 recording, which repeats the routes in its keyframes", async () => {
    const events = [
      { timestamp: 0, type: "direction", data: direction("a", 0, 3) },
      { timestamp: 0, type: "waypoint", data: {} },
    ];
    const state = { vehicles: [], directions: [direction("a", 0, 3)], incidents: [] };
    const written = [
      { format: "moveet-recording", version: 1, startTime: START, vehicleCount: 1, options },
      ...events,
      { timestamp: 0, type: "keyframe", state: { ...state, heatzones: null } },
      { timestamp: 1000, type: "waypoint", data: {} },
    ];
    fs.writeFileSync(file, written.map((line) => JSON.stringify(line)).join("\n"));
    for (const inMemoryBytes of [undefined, 0]) {
      expect(await seek(1000, inMemoryBytes)).toEqual([["direction", direction("a", 0, 3)]]);
    }
  });

  it("leaves out a last line that was cut off", async () => {
    recordRun();
    const whole = await seek(17_000, 0);
    fs.appendFileSync(file, '{"timestamp":18000,"type":"vehicle","data":{"vehi');
    for (const inMemoryBytes of [undefined, 0]) {
      expect(await seek(17_000, inMemoryBytes)).toEqual(whole);
    }
  });
});

describe("a recording that fails", () => {
  const failed = () => {
    const failures: RecordingFailure[] = [];
    recorder.on("recording:error", (failure) => failures.push(failure));
    return failures;
  };

  it("ends without throwing at the simulation when a line cannot be made", () => {
    const failures = failed();
    start();
    recorder.recordEvent("waypoint", {
      toJSON: () => {
        throw new RangeError("Invalid string length");
      },
    });
    expect(failures.map(({ error }) => error)).toEqual([
      "Recording stopped: Invalid string length",
    ]);
    expect(recorder.isRecording()).toBe(false);
    expect(recorder.getFailure()).toBe(failures[0].error);

    recorder.recordEvent("waypoint", {});
    recorder.captureVehicleSnapshot([vehicle("a", 1)]);
    expect(failures).toHaveLength(1);

    start();
    expect(recorder.getFailure()).toBeUndefined();
  });

  it("keeps what was written before the disk filled up, in whole lines", async () => {
    const failures = failed();
    const write = fs.writeSync;
    let full = false;
    vi.spyOn(fs, "writeSync").mockImplementation(((fd: number, bytes: Buffer, from: number) => {
      if (!full) return write(fd, bytes, from);
      if (from > 0) throw new Error("ENOSPC: no space left on device, write");
      return write(fd, bytes, 0, 25);
    }) as typeof fs.writeSync);

    start();
    // A thousand lines are written at once.
    for (let i = 0; i < 1500; i++) recorder.recordEvent("waypoint", { i });
    full = true;
    for (let i = 0; i < 1500 && recorder.isRecording(); i++) recorder.recordEvent("waypoint", {});

    expect(failures).toHaveLength(1);
    expect(failures[0].error).toMatch(/no space left on device/);
    expect(failures[0].recording.fileSize).toBe(fs.statSync(file).size);
    expect(lines()).toHaveLength(1001);
    await expect(seek(0)).resolves.toBeDefined();
  });

  it("says so when its last lines cannot be written", () => {
    const failures = failed();
    start();
    recorder.recordEvent("waypoint", {});
    vi.spyOn(fs, "writeSync").mockImplementation(() => {
      throw new Error("EIO: i/o error, write");
    });
    expect(() => recorder.stopRecording()).toThrow("Recording stopped: EIO");
    expect(recorder.isRecording()).toBe(false);
    expect(failures).toHaveLength(1);
  });
});
