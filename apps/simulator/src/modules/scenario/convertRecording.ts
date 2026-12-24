import fs from "fs";
import type { Scenario, ScenarioEvent, ScenarioAction } from "./types";
import { readLineHead, readLines, ROADS_LINE, RoadTable } from "../recordingFile";
import type { RecordingHeader, RecordingEvent, VehicleType } from "../../types";

// ─── Public interface ──────────────────────────────────────────────

export interface ConvertOptions {
  name?: string;
  description?: string;
}

/**
 * Converts a parsed NDJSON recording into a repeatable scenario.
 *
 * Extracts user-initiated events (spawns, incidents, dispatches) and
 * discards per-tick noise (vehicle positions, heatzones, waypoints, etc.).
 * Spawns within a 1-second window are aggregated into a single
 * `spawn_vehicles` action.
 */
export function convertRecordingToScenario(
  header: RecordingHeader,
  events: RecordingEvent[],
  options?: ConvertOptions
): Scenario {
  const scenarioEvents: ScenarioEvent[] = [];

  // 1. Extract a set_options event at t=0 from the header
  scenarioEvents.push({
    at: 0,
    action: {
      type: "set_options" as const,
      options: header.options,
    },
  });

  // 2. Walk events and convert relevant ones
  const spawnBuffer: Array<{
    timestampMs: number;
    data: Record<string, unknown>;
  }> = [];

  for (const event of events) {
    switch (event.type) {
      case "spawn":
        spawnBuffer.push({ timestampMs: event.timestamp, data: event.data });
        break;

      case "incident": {
        if (event.data.action !== "created") break;
        const action = buildIncidentAction(event.data);
        if (action) {
          scenarioEvents.push({ at: msToSeconds(event.timestamp), action });
        }
        break;
      }

      case "direction": {
        const action = buildDispatchAction(event.data);
        if (action) {
          scenarioEvents.push({ at: msToSeconds(event.timestamp), action });
        }
        break;
      }

      // All other event types are discarded
      default:
        break;
    }
  }

  // 3. Aggregate spawns into time-windowed batches
  const spawnActions = aggregateSpawns(spawnBuffer);
  for (const sa of spawnActions) {
    scenarioEvents.push(sa);
  }

  // 4. Sort all events by time
  scenarioEvents.sort((a, b) => a.at - b.at);

  // 5. Compute duration: last event timestamp + 60s buffer
  const lastEventAt = scenarioEvents.length > 0 ? scenarioEvents[scenarioEvents.length - 1].at : 0;
  const duration = lastEventAt + 60;

  return {
    name: options?.name ?? `Recording ${header.startTime}`,
    description: options?.description,
    city: undefined,
    version: 1,
    events: scenarioEvents,
    duration,
  };
}

// ─── NDJSON parser ─────────────────────────────────────────────────

/** Most of a recording, and nothing a scenario takes over. */
const SKIPPED_LINES = ["vehicle", "keyframe", "heatzone", "waypoint"];

/**
 * Reads the header of a recording and its events, without those that repeat
 * where the vehicles are.
 */
export async function parseRecording(filePath: string): Promise<{
  header: RecordingHeader;
  events: RecordingEvent[];
}> {
  let header: RecordingHeader | undefined;
  const events: RecordingEvent[] = [];
  const roads = new RoadTable();
  const fd = fs.openSync(filePath, "r");
  try {
    for await (const { bytes } of readLines(fd)) {
      const type = header && readLineHead(bytes)?.type;
      if (type && SKIPPED_LINES.includes(type)) continue;
      const line = JSON.parse(bytes.toString());
      if (!header) header = line as RecordingHeader;
      else if (line.type === ROADS_LINE) roads.add(line.data);
      else events.push({ ...line, data: roads.unpack(line.type, line.data) });
    }
  } finally {
    fs.closeSync(fd);
  }
  if (!header) throw new Error("Empty recording file");
  return { header, events };
}

// ─── Helpers ───────────────────────────────────────────────────────

function msToSeconds(ms: number): number {
  return Math.round(ms / 1000);
}

/**
 * Aggregates individual spawn events into batched `spawn_vehicles` actions.
 * Spawns within a 1-second window (1000 ms) are merged into a single action.
 */
function aggregateSpawns(
  spawns: Array<{ timestampMs: number; data: Record<string, unknown> }>
): ScenarioEvent[] {
  if (spawns.length === 0) return [];

  // Sort by timestamp
  const sorted = [...spawns].sort((a, b) => a.timestampMs - b.timestampMs);

  const result: ScenarioEvent[] = [];
  let windowStart = sorted[0].timestampMs;
  let count = 0;
  const vehicleTypes: Partial<Record<VehicleType, number>> = {};

  function flushWindow(atMs: number): void {
    if (count === 0) return;
    const action: ScenarioAction = {
      type: "spawn_vehicles" as const,
      count,
      ...(Object.keys(vehicleTypes).length > 0 ? { vehicleTypes: { ...vehicleTypes } } : {}),
    };
    result.push({ at: msToSeconds(atMs), action });
  }

  for (const spawn of sorted) {
    if (spawn.timestampMs - windowStart > 1000) {
      flushWindow(windowStart);
      // Reset
      windowStart = spawn.timestampMs;
      count = 0;
      for (const key of Object.keys(vehicleTypes) as VehicleType[]) {
        delete vehicleTypes[key];
      }
    }
    count++;
    const vType = spawn.data.vehicleType as VehicleType | undefined;
    if (vType) {
      vehicleTypes[vType] = (vehicleTypes[vType] ?? 0) + 1;
    }
  }

  // Flush last window
  flushWindow(windowStart);

  return result;
}

interface RecordedWaypoint {
  position?: unknown;
  lat?: number;
  lng?: number;
  dwellTime?: number;
  label?: string;
}

/** A place as a recording writes it: `[lat, lng]`, or `{ lat, lng }`. */
function toLatLng(value: unknown): { lat: number; lng: number } | undefined {
  const [lat, lng] = Array.isArray(value)
    ? value
    : [(value as { lat?: unknown } | null)?.lat, (value as { lng?: unknown } | null)?.lng];
  return typeof lat === "number" && typeof lng === "number" ? { lat, lng } : undefined;
}

/** Longer than any recording. */
const UNTIL_REMOVED_S = 7 * 24 * 3600;

function buildIncidentAction(data: Record<string, unknown>): ScenarioAction | null {
  const incidentType = data.type as string | undefined;
  if (!incidentType || !["accident", "closure", "construction"].includes(incidentType)) {
    return null;
  }

  // A recorded incident is an IncidentDTO, which counts in milliseconds and
  // always says when it expires: null for one that lasts until it is removed. A
  // scenario counts in seconds.
  const inMs = typeof data.expiresAt === "number";
  let duration = 120;
  if (typeof data.duration === "number") duration = inMs ? data.duration / 1000 : data.duration;
  else if (data.autoClears === false) duration = UNTIL_REMOVED_S;
  const severity = typeof data.severity === "number" ? data.severity : undefined;
  const edgeIds = Array.isArray(data.edgeIds) ? (data.edgeIds as string[]) : undefined;
  const position = toLatLng(data.position);

  // At least one of edgeIds or position must be present
  if (!edgeIds && !position) return null;

  return {
    type: "create_incident" as const,
    incidentType: incidentType as "accident" | "closure" | "construction",
    duration,
    ...(severity !== undefined ? { severity } : {}),
    ...(edgeIds ? { edgeIds } : {}),
    ...(position ? { position } : {}),
  };
}

function buildDispatchAction(data: Record<string, unknown>): ScenarioAction | null {
  const vehicleId = data.vehicleId as string | undefined;
  if (!vehicleId) return null;

  // Nobody asked for these: a random wander, or the same trip on a new path.
  if (data.reason === "random" || data.reason === "reroute") return null;

  // Extract waypoints from direction data
  const waypoints = ((data.waypoints as RecordedWaypoint[] | undefined) ?? []).flatMap((wp) => {
    const place = toLatLng(wp.position ?? wp);
    if (!place) return [];
    return [
      {
        ...place,
        // The simulator records "no dwell" as 0, which a scenario does not accept.
        ...(wp.dwellTime ? { dwellTime: wp.dwellTime } : {}),
        ...(wp.label !== undefined ? { label: wp.label } : {}),
      },
    ];
  });

  // A trip to a single place carries no waypoints, only the route that leads there.
  if (waypoints.length === 0 && data.reason === "dispatch") {
    const edges = (data.route as { edges?: Array<{ end?: { coordinates?: unknown } }> } | undefined)
      ?.edges;
    const end = toLatLng(edges?.at(-1)?.end?.coordinates);
    if (end) waypoints.push(end);
  }
  if (waypoints.length === 0) return null;

  return {
    type: "dispatch" as const,
    vehicleId,
    waypoints,
  };
}
