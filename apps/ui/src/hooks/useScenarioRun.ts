import { useCallback, useEffect, useState } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import type {
  ApiResponse,
  ScenarioDocument,
  ScenarioEventPayload,
  ScenarioStartOptions,
  ScenarioStatus,
} from "@/types";
import { useReconnect } from "./useReconnect";

const IDLE: ScenarioStatus = {
  state: "idle",
  scenario: null,
  elapsed: 0,
  eventIndex: 0,
  eventsExecuted: 0,
  upcomingEvents: [],
};

const LOG_LIMIT = 100;
const POLL_MS = 1000;

export interface ScenarioLogEntry {
  id: number;
  /** Seconds from the scenario start; undefined when the message has none. */
  time?: number;
  /** What happened: a timeline action, or a step in the run's life. */
  label: string;
  error?: string;
}

export interface UseScenarioRun {
  status: ScenarioStatus;
  log: ScenarioLogEntry[];
  /** Counts runs that ended while mounted, to refetch what depends on them. */
  ended: number;
  start: (options?: ScenarioStartOptions) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<void>;
  /** Loads a library file. Resolves false when the simulator refused it. */
  load: (fileName: string) => Promise<boolean>;
  /** Loads an unsaved scenario and starts it. Resolves false when it was refused. */
  run: (scenario: ScenarioDocument) => Promise<boolean>;
}

let nextId = 0;

function logEntry(data: ScenarioEventPayload): ScenarioLogEntry {
  const id = nextId++;
  const stage = data.type?.replace("scenario:", "") ?? "event";
  if (stage === "event" || stage === "event-error") {
    return { id, time: data.at, label: data.action?.type ?? stage, error: data.error };
  }
  // Pause and resume report elapsed time in milliseconds, completion in seconds.
  const inMs = stage === "paused" || stage === "resumed";
  const time = data.elapsed === undefined ? undefined : data.elapsed / (inMs ? 1000 : 1);
  return { id, time: stage === "started" ? 0 : time, label: `run ${stage}` };
}

/**
 * The scenario the simulator has loaded and its run: transport, grade and
 * event log. Status is polled while a run is in progress (the grade moves with
 * the fleet, and nothing broadcasts that) and refetched on every scenario
 * message, so a run started elsewhere shows up too.
 */
export function useScenarioRun(): UseScenarioRun {
  const [status, setStatus] = useState<ScenarioStatus>(IDLE);
  const [log, setLog] = useState<ScenarioLogEntry[]>([]);
  const [ended, setEnded] = useState(0);

  const refresh = useCallback(() => {
    client.getScenarioStatus().then((res) => {
      if (res.data) setStatus(res.data);
    });
  }, []);

  useEffect(() => refresh(), [refresh]);
  useReconnect(refresh);

  const active = status.state !== "idle";
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  useEffect(() => {
    return client.onScenarioEvent((data) => {
      const entry = logEntry(data);
      setLog((prev) =>
        data.type === "scenario:started" ? [entry] : [entry, ...prev].slice(0, LOG_LIMIT)
      );
      if (data.type === "scenario:completed" || data.type === "scenario:stopped") {
        setEnded((n) => n + 1);
      }
      if (data.type !== "scenario:event") refresh();
    });
  }, [refresh]);

  const transport = useCallback(async (call: () => Promise<ApiResponse<ScenarioStatus>>) => {
    const res = await call();
    if (res.data) setStatus(res.data);
    else toast.error(res.error ?? "The scenario command failed");
  }, []);

  const start = useCallback(
    (options?: ScenarioStartOptions) => transport(() => client.startScenario(options)),
    [transport]
  );
  const pause = useCallback(() => transport(client.pauseScenario), [transport]);
  const resume = useCallback(() => transport(client.resumeScenario), [transport]);
  const stop = useCallback(() => transport(client.stopScenario), [transport]);

  const load = useCallback(
    async (fileName: string) => {
      const res = await client.loadScenarioByName(fileName);
      if (!res.data) {
        toast.error(res.error ?? `Could not load ${fileName}`);
        return false;
      }
      setLog([]);
      refresh();
      return true;
    },
    [refresh]
  );

  const run = useCallback(
    async (scenario: ScenarioDocument) => {
      const res = await client.loadScenario(scenario);
      if (!res.data) {
        toast.error(res.error ?? "The simulator refused the scenario");
        return false;
      }
      await start();
      return true;
    },
    [start]
  );

  return { status, log, ended, start, pause, resume, stop, load, run };
}
