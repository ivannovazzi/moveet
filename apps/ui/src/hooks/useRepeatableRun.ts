import { useCallback, useEffect, useState } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import type { RepeatableRunOptions, RepeatableRunStatus, ScenarioRunRecord } from "@/types";
import { useReconnect } from "./useReconnect";

export interface UseRepeatableRun {
  status: RepeatableRunStatus;
  /** The finished run, once `status` names it. */
  record: ScenarioRunRecord | null;
  start: (options: RepeatableRunOptions) => Promise<void>;
  cancel: () => Promise<void>;
}

/** The run from a seed that goes on next to the live simulation, or the last one. */
export function useRepeatableRun(): UseRepeatableRun {
  const [status, setStatus] = useState<RepeatableRunStatus>({ state: "idle", progress: 0 });
  const [record, setRecord] = useState<ScenarioRunRecord | null>(null);
  const { runId } = status;

  const refresh = useCallback(() => {
    void client.getRepeatableRun().then((res) => {
      if (res.data) setStatus(res.data);
    });
  }, []);
  useEffect(() => {
    refresh();
    return client.onRepeatableRun(setStatus);
  }, [refresh]);
  useReconnect(refresh);

  useEffect(() => {
    setRecord(null);
    if (!runId) return;
    let current = true;
    void client.getScenarioRun(runId).then((res) => {
      if (current && res.data) setRecord(res.data);
    });
    return () => {
      current = false;
    };
  }, [runId]);

  const start = useCallback(async (options: RepeatableRunOptions) => {
    const res = await client.startRepeatableRun(options);
    if (!res.data) toast.error(res.error ?? "The run could not start");
  }, []);
  const cancel = useCallback(async () => {
    const res = await client.cancelRepeatableRun();
    if (!res.data) toast.error(res.error ?? "The run could not be cancelled");
  }, []);

  return { status, record, start, cancel };
}
