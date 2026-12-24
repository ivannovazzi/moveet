import fs from "fs";
import { EventEmitter } from "events";
import type { RecordingHeader, RecordingEvent, ReplayStatus, VehicleSnapshot } from "../types";
import {
  KeyframeStateAccumulator,
  type KeyframeState,
  type DirectionReference,
} from "./RecordingManager";
import { readLineHead, readLines, ROADS_LINE, RoadTable } from "./recordingFile";
import logger from "../utils/logger";

/**
 * Recordings up to this size are held in memory. One line of a larger one is
 * read at a time: ten minutes of 10,000 vehicles take over a gigabyte, which
 * does not fit next to the simulation.
 */
const IN_MEMORY_BYTES = 64_000_000;

/** Longest that events which are due keep the rest of the simulator waiting. */
const SLICE_MS = 20;

/** What a recording says about a vehicle from one of its events on. */
interface Description extends Pick<VehicleSnapshot, "name" | "type"> {
  from: number;
}

/**
 * A recording names a vehicle on its first snapshot only. This puts the name
 * and type on the later ones as well, so that playback can start anywhere.
 * Snapshots from recordings without names stay as they are.
 */
class Roster {
  private readonly vehicles = new Map<string, Description[]>();

  /** Takes in the names an event gives. Events come in the order of the file. */
  learn(vehicles: unknown, event: number): void {
    if (!Array.isArray(vehicles)) return;
    for (const v of vehicles as (VehicleSnapshot | null)[]) {
      if (!v || (v.name === undefined && v.type === undefined)) continue;
      const history = this.vehicles.get(v.id) ?? [];
      const known = history.at(-1);
      const name = v.name ?? known?.name;
      const type = v.type ?? known?.type;
      if (name === known?.name && type === known?.type) continue;
      history.push({ from: event, name, type });
      this.vehicles.set(v.id, history);
    }
  }

  /** Puts names on the vehicles as they were known at an event. */
  describe(vehicles: unknown, event: number): void {
    if (!Array.isArray(vehicles)) return;
    for (const v of vehicles as (VehicleSnapshot | null)[]) {
      const known = v && this.vehicles.get(v.id)?.findLast(({ from }) => from <= event);
      if (!known) continue;
      if (known.name !== undefined) v.name ??= known.name;
      if (known.type !== undefined) v.type ??= known.type;
    }
  }
}

/** Where a line is in the file, and what it holds if that is kept in memory. */
interface IndexedLine<T> {
  timestamp: number;
  offset: number;
  length: number;
  content?: T;
}

type IndexedEvent = IndexedLine<RecordingEvent["data"]> & Pick<RecordingEvent, "type">;

type ReplayState = "idle" | "playing" | "paused";

/** A keyframe as indexed at load time. */
interface LoadedKeyframe extends IndexedLine<KeyframeState> {
  /**
   * Index into `events` of the first event NOT yet folded into the state.
   * Keyframes are written immediately after the event they include, so this is
   * `events.length` at the moment the line was read.
   */
  eventIndex: number;
}

/**
 * Diagnostics for the most recent {@link ReplayManager.seekTo} call.
 *
 * Exposed so the work a seek performs can be asserted directly (rather than
 * timing it, which is flaky). `eventsRolledForward` is the whole cost that
 * scales with anything: with keyframes it is bounded by the number of events
 * inside one keyframe interval, independent of how long the recording is.
 */
export interface SeekStats {
  /** Events folded to reconstruct state at the seek target. */
  eventsRolledForward: number;
  /** Whether a keyframe was found and used as the starting point. */
  usedKeyframe: boolean;
  /** Index of the keyframe used, or -1 when replaying the fold from the start. */
  keyframeIndex: number;
  /** Index in `events` the fold started from (0 without a keyframe). */
  startIndex: number;
  /** Index in `events` the fold stopped at (the new playback position). */
  targetIndex: number;
}

type ReplayEventMap = {
  vehicle: [unknown];
  direction: [unknown];
  "incident:created": [unknown];
  "incident:cleared": [unknown];
  heatzones: [unknown];
  "waypoint:reached": [unknown];
  "route:completed": [unknown];
  "vehicle:rerouted": [unknown];
  "geofence:event": [unknown];
  "simulation:start": [unknown];
  "simulation:stop": [unknown];
  "simulation:reset": [unknown];
  "replay:status": [ReplayStatus];
  replayEnd: [];
};

export class ReplayManager extends EventEmitter<ReplayEventMap> {
  private events: IndexedEvent[] = [];
  private roads = new RoadTable();
  private roster = new Roster();
  /** The recording, open for as long as it may be played. */
  private fd: number | null = null;
  private header: RecordingHeader | null = null;
  private filePath: string | null = null;

  /**
   * Full-state keyframes indexed by their position in `events`, in file order
   * (therefore sorted by both `timestamp` and `eventIndex`). Empty for
   * recordings made before keyframes existed — seek then folds from index 0.
   */
  private keyframes: LoadedKeyframe[] = [];

  private lastSeekStats: SeekStats = {
    eventsRolledForward: 0,
    usedKeyframe: false,
    keyframeIndex: -1,
    startIndex: 0,
    targetIndex: 0,
  };

  private state: ReplayState = "idle";
  private speed: number = 1.0;
  private currentIndex: number = 0;
  private playbackTimer: NodeJS.Timeout | null = null;

  /** Wall-clock time when playback started (or resumed) */
  private playbackStartWall: number = 0;
  /** Recording timestamp corresponding to playbackStartWall */
  private playbackStartRecTs: number = 0;

  /** @param inMemoryBytes - Size up to which a recording is held in memory. */
  constructor(private readonly inMemoryBytes = IN_MEMORY_BYTES) {
    super();
  }

  /**
   * Loads and validates an NDJSON recording file. Reads the header (first line)
   * and finds all events. A small recording is held in memory; the events of a
   * large one are read when they are due.
   *
   * @param filePath - Path to the NDJSON recording file
   * @returns The recording header metadata
   */
  async loadRecording(filePath: string): Promise<RecordingHeader> {
    this.cleanup();

    this.filePath = filePath;
    this.events = [];
    this.keyframes = [];
    this.header = null;
    this.roads = new RoadTable();
    this.roster = new Roster();

    this.fd = fs.openSync(filePath, "r");
    let header: RecordingHeader;
    try {
      header = await this.indexFile(this.fd);
    } catch (error) {
      this.cleanup();
      throw error;
    }

    this.state = "idle";
    this.currentIndex = 0;
    this.emitStatus();

    return header;
  }

  private async indexFile(fd: number): Promise<RecordingHeader> {
    const inMemory = fs.fstatSync(fd).size <= this.inMemoryBytes;

    for await (const { offset, bytes, ended } of readLines(fd)) {
      if (!this.header) {
        const parsed = JSON.parse(bytes.toString());
        if (parsed.format !== "moveet-recording" || ![1, 2].includes(parsed.version)) {
          throw new Error(
            `Invalid recording format: expected moveet-recording v1 or v2, got ${parsed.format} v${parsed.version}`
          );
        }
        this.header = parsed as RecordingHeader;
        continue;
      }

      let head = readLineHead(bytes);
      let parsed: { data?: RecordingEvent["data"]; state?: KeyframeState } | undefined;
      const names = head?.type === "vehicle" && bytes.includes('"name":');
      if (inMemory || !ended || !head || names || head.type === ROADS_LINE) {
        try {
          const line = JSON.parse(bytes.toString());
          head = { timestamp: line.timestamp, type: line.type };
          parsed = line;
        } catch (error) {
          // The simulator was stopped while it wrote this line.
          if (!ended) break;
          throw error;
        }
      }
      if (!head) continue;
      const line = { timestamp: head.timestamp, offset, length: bytes.length };
      const eventIndex = this.events.length;

      // Keyframe lines are an index, not playback content: they never reach
      // `events` and are never emitted during normal forward playback (which
      // must stay byte-identical to pre-keyframe behaviour). Recordings written
      // before this feature simply contain none.
      if (head.type === "keyframe") {
        const content = inMemory ? this.completeKeyframe(parsed?.state, eventIndex) : undefined;
        this.keyframes.push({ ...line, eventIndex, content });
        continue;
      }
      if (head.type === ROADS_LINE) {
        this.roads.add(parsed?.data ?? {});
        continue;
      }

      const type = head.type as RecordingEvent["type"];
      if (type === "vehicle") this.roster.learn(parsed?.data?.vehicles, eventIndex);
      const content = inMemory ? this.completeEvent(type, parsed?.data, eventIndex) : undefined;
      this.events.push({ ...line, type, content });
    }

    if (!this.header) {
      throw new Error("Recording file is empty or missing header");
    }

    if (this.events.length === 0) {
      throw new Error("Recording contains no events");
    }

    return this.header;
  }

  /** Spells out what a line of the recording leaves to earlier lines. */
  private completeEvent(
    type: RecordingEvent["type"],
    data: RecordingEvent["data"] | undefined,
    index: number
  ): RecordingEvent["data"] {
    if (type === "vehicle") this.roster.describe(data?.vehicles, index);
    return this.roads.unpack(type, data as RecordingEvent["data"]);
  }

  private completeKeyframe(state: KeyframeState | undefined, eventIndex: number): KeyframeState {
    this.roster.describe(state?.vehicles, eventIndex - 1);
    return (state ?? {}) as KeyframeState;
  }

  private readLine({ offset, length }: { offset: number; length: number }): unknown {
    if (this.fd === null) throw new Error("No recording loaded");
    const bytes = Buffer.alloc(length);
    fs.readSync(this.fd, bytes, 0, length, offset);
    return JSON.parse(bytes.toString());
  }

  /** The payload of an event, from memory or from the file. */
  private eventData(index: number): RecordingEvent["data"] {
    const event = this.events[index];
    if (event.content) return event.content;
    const { data } = this.readLine(event) as Partial<RecordingEvent>;
    return this.completeEvent(event.type, data, index);
  }

  /** The state in a keyframe, with every route in it. */
  private keyframeState(keyframe: LoadedKeyframe): KeyframeState {
    const state =
      keyframe.content ??
      this.completeKeyframe(
        (this.readLine(keyframe) as { state?: KeyframeState }).state,
        keyframe.eventIndex
      );
    const directions = (state.directions ?? []).map((direction) => {
      const { event } = direction as unknown as DirectionReference;
      return typeof event === "number" ? this.eventData(event) : direction;
    });
    return { ...state, directions };
  }

  /**
   * Begins replaying events at the recorded timestamps, adjusted by the
   * speed multiplier.
   *
   * @param speed - Playback speed multiplier (default: 1.0)
   */
  startReplay(speed?: number): void {
    if (!this.header || this.events.length === 0) {
      throw new Error("No recording loaded");
    }

    this.speed = speed ?? 1.0;
    this.state = "playing";
    this.currentIndex = 0;

    this.playbackStartRecTs = this.events[0].timestamp;
    this.playbackStartWall = Date.now();

    this.scheduleNextEvent();
    this.emitStatus();
  }

  /**
   * Changes playback speed without restarting. Re-anchors timing
   * so remaining events play at the new rate from the current position.
   */
  setSpeed(speed: number): void {
    this.speed = speed;

    if (this.state === "playing" && this.currentIndex < this.events.length) {
      // Re-anchor: treat "now" as the start for the current event
      if (this.playbackTimer) {
        clearTimeout(this.playbackTimer);
        this.playbackTimer = null;
      }
      this.playbackStartRecTs = this.events[this.currentIndex].timestamp;
      this.playbackStartWall = Date.now();
      this.scheduleNextEvent();
    }

    this.emitStatus();
  }

  /**
   * Pauses playback, saving the current position.
   */
  pauseReplay(): void {
    if (this.state !== "playing") return;

    this.state = "paused";
    if (this.playbackTimer) {
      clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
    this.emitStatus();
  }

  /**
   * Resumes playback from the paused position.
   */
  resumeReplay(): void {
    if (this.state !== "paused") return;

    this.state = "playing";

    // Re-anchor wall clock to current position
    if (this.currentIndex < this.events.length) {
      this.playbackStartRecTs = this.events[this.currentIndex].timestamp;
      this.playbackStartWall = Date.now();
    }

    this.scheduleNextEvent();
    this.emitStatus();
  }

  /**
   * Stops playback completely and resets state.
   */
  stopReplay(): void {
    this.cleanup();
    this.state = "idle";
    this.currentIndex = 0;
    this.events = [];
    this.keyframes = [];
    this.header = null;
    this.filePath = null;
    this.emitStatus();
  }

  /**
   * Seeks to a specific timestamp (ms offset from recording start).
   *
   * Restores the full render state at the target before resuming: it jumps to
   * the nearest preceding full-state keyframe and rolls forward only the events
   * between that keyframe and the target, then emits the reconstructed state on
   * the ordinary replay channels. The rolled-forward span is bounded by the
   * keyframe cadence, so the cost does not grow with the length of the
   * recording.
   *
   * Recordings with no keyframes (anything written before keyframes existed)
   * fall back to folding from the first event — the previous behaviour, and
   * still correct, just O(session length).
   *
   * @param timestamp - Target timestamp in ms offset from the start of the recording
   */
  seekTo(timestamp: number): void {
    if (!this.header || this.events.length === 0) {
      throw new Error("No recording loaded");
    }

    const wasPlaying = this.state === "playing";

    // Cancel any pending scheduled event
    if (this.playbackTimer) {
      clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }

    // The absolute target timestamp in recording time
    const recordingStartTs = this.events[0].timestamp;
    const targetTs = recordingStartTs + timestamp;

    // Binary search: find first event at or after targetTs
    let lo = 0;
    let hi = this.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.events[mid].timestamp < targetTs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    this.currentIndex = lo;
    this.restoreStateAt(lo);

    if (wasPlaying || this.state === "playing") {
      this.state = "playing";
      if (this.currentIndex < this.events.length) {
        this.playbackStartRecTs = this.events[this.currentIndex].timestamp;
        this.playbackStartWall = Date.now();
        this.scheduleNextEvent();
      } else {
        this.state = "idle";
        this.emit("replayEnd");
      }
    }

    this.emitStatus();
  }

  /**
   * Diagnostics for the most recent {@link seekTo} call.
   */
  getSeekStats(): SeekStats {
    return { ...this.lastSeekStats };
  }

  /** Number of full-state keyframes found in the loaded recording. */
  getKeyframeCount(): number {
    return this.keyframes.length;
  }

  /**
   * Reconstructs the render state as of `targetIndex` (exclusive) and emits it
   * on the ordinary replay channels.
   *
   * Starts from the newest keyframe whose covered span ends at or before
   * `targetIndex`, then folds the remaining events. Without keyframes it folds
   * from zero, which is exactly what a replay-from-start would converge to.
   */
  private restoreStateAt(targetIndex: number): void {
    const accumulator = new KeyframeStateAccumulator();

    // Binary search for the last keyframe with eventIndex <= targetIndex.
    // Comparing indices (not timestamps) is what keeps this exact when several
    // events share a timestamp.
    let keyframeIndex = -1;
    let lo = 0;
    let hi = this.keyframes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.keyframes[mid].eventIndex <= targetIndex) {
        keyframeIndex = mid;
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    let startIndex = 0;
    if (keyframeIndex >= 0) {
      accumulator.loadFrom(this.keyframeState(this.keyframes[keyframeIndex]));
      startIndex = this.keyframes[keyframeIndex].eventIndex;
    }

    let rolledForward = 0;
    for (let i = startIndex; i < targetIndex; i++) {
      accumulator.apply(this.events[i].type, this.eventData(i));
      rolledForward++;
    }

    this.lastSeekStats = {
      eventsRolledForward: rolledForward,
      usedKeyframe: keyframeIndex >= 0,
      keyframeIndex,
      startIndex,
      targetIndex,
    };

    if (accumulator.isEmpty()) return;

    // Emit on the SAME channels with the SAME payload shapes normal playback
    // uses — a client cannot tell a restored state apart from having received
    // every earlier event.
    const state = accumulator.toKeyframeState();

    if (state.heatzones) {
      this.emit("heatzones", state.heatzones);
    }
    for (const incident of state.incidents) {
      this.emit("incident:created", incident);
    }
    if (state.vehicles.length > 0) {
      this.emit("vehicle", { vehicles: state.vehicles });
    }
    for (const direction of state.directions) {
      this.emit("direction", direction);
    }
  }

  /**
   * Returns the current replay status.
   */
  getStatus(): ReplayStatus {
    if (!this.header || this.events.length === 0) {
      return { mode: "live" };
    }

    const firstTs = this.events[0].timestamp;
    const lastTs = this.events[this.events.length - 1].timestamp;
    const duration = lastTs - firstTs;

    const currentTs =
      this.currentIndex < this.events.length ? this.events[this.currentIndex].timestamp : lastTs;

    const currentTime = currentTs - firstTs;
    const progress = duration > 0 ? currentTime / duration : 1;

    return {
      mode: "replay",
      file: this.filePath ?? undefined,
      progress,
      duration,
      currentTime,
      speed: this.speed,
      paused: this.state === "paused",
    };
  }

  /**
   * Schedules the next event for emission using setTimeout.
   * Chains through all events sequentially.
   */
  private scheduleNextEvent(): void {
    if (this.state !== "playing") return;
    if (this.currentIndex >= this.events.length) {
      this.state = "idle";
      this.emitStatus();
      this.emit("replayEnd");
      return;
    }

    this.playbackTimer = setTimeout(
      () => {
        // A large fleet sets off with thousands of events at once, and a timer
        // each would hold them up by a millisecond each.
        const sliceEnd = Date.now() + SLICE_MS;
        do {
          if (!this.playEvent()) return;
        } while (this.untilNextEvent() <= 0 && Date.now() < sliceEnd);
        this.scheduleNextEvent();
      },
      Math.max(0, this.untilNextEvent())
    );
  }

  /** Milliseconds until the next event is due; Infinity after the last one. */
  private untilNextEvent(): number {
    const event = this.events[this.currentIndex];
    if (!event) return Infinity;
    return (
      (event.timestamp - this.playbackStartRecTs) / this.speed -
      (Date.now() - this.playbackStartWall)
    );
  }

  /** Emits the next event. False when playback is not to go on. */
  private playEvent(): boolean {
    if (this.state !== "playing") return false;
    const index = this.currentIndex;
    const { timestamp, type } = this.events[index];
    let data: RecordingEvent["data"];
    try {
      data = this.eventData(index);
    } catch (error) {
      logger.error(`Replay stopped, ${this.filePath} cannot be read further: ${error}`);
      this.state = "idle";
      this.emitStatus();
      this.emit("replayEnd");
      return false;
    }
    this.emitRecordingEvent({ timestamp, type, data });
    this.currentIndex++;
    return true;
  }

  /**
   * Emits a recording event using the appropriate event name.
   */
  private emitRecordingEvent(event: RecordingEvent): void {
    switch (event.type) {
      case "vehicle":
        this.emit("vehicle", event.data);
        break;
      case "direction":
        this.emit("direction", event.data);
        break;
      case "incident":
        // Incident events contain an "action" field to distinguish created/cleared
        if (event.data.action === "created") {
          this.emit("incident:created", event.data);
        } else if (event.data.action === "cleared") {
          this.emit("incident:cleared", event.data);
        }
        break;
      case "heatzone":
        this.emit("heatzones", event.data);
        break;
      case "waypoint":
        this.emit("waypoint:reached", event.data);
        break;
      case "route:completed":
        this.emit("route:completed", event.data);
        break;
      case "vehicle:rerouted":
        this.emit("vehicle:rerouted", event.data);
        break;
      case "geofence":
        // Re-emitted on the same channel the live run uses, so a replayed
        // session shows the same geofence ticks the live session did.
        this.emit("geofence:event", event.data);
        break;
      case "simulation:start":
        this.emit("simulation:start", event.data);
        break;
      case "simulation:stop":
        this.emit("simulation:stop", event.data);
        break;
      case "simulation:reset":
        this.emit("simulation:reset", event.data);
        break;
      // spawn and despawn are informational; no dedicated WS event
      default:
        break;
    }
  }

  /**
   * Emits the current replay status.
   */
  private emitStatus(): void {
    this.emit("replay:status", this.getStatus());
  }

  /**
   * Cleans up timers, closes the file and resets playback state.
   */
  private cleanup(): void {
    if (this.fd !== null) {
      fs.closeSync(this.fd);
      this.fd = null;
    }
    if (this.playbackTimer) {
      clearTimeout(this.playbackTimer);
      this.playbackTimer = null;
    }
  }
}
