import { useCallback, useEffect, useRef } from "react";
import client from "@/utils/client";
import { resetSimulation } from "@/lib/transport";
import type { ModeGuard } from "./useModeGuard";

export interface RunState {
  running: boolean;
  /** Kilometres driven since the simulator last reset. */
  distance: number;
  /** Jobs on the board. */
  jobs: number;
}

/**
 * The one way to reset from the UI: asks first when there is a run to lose.
 *
 * Reset sits one key away from Pause and throws away the whole run, so a slip
 * cost everything since Start. A run exists when the simulation has been seen
 * running, when the fleet has covered ground (it ran before this page opened),
 * or when there are jobs. A fresh simulation still resets on the first press.
 */
export function useResetRequest(guard: ModeGuard, run: RunState): () => void {
  const hasRun = useRef(false);
  if (run.running) hasRun.current = true;

  const runRef = useRef(run);
  runRef.current = run;
  // Analytics keep the old distance until the next run reports, so what counts
  // is distance added since the last reset, not the figure itself.
  const distanceAtReset = useRef(0);

  useEffect(() => {
    const onReset = () => {
      hasRun.current = false;
      distanceAtReset.current = runRef.current.distance;
    };
    client.onReset(onReset);
    return () => client.offReset(onReset);
  }, []);

  const { request } = guard;
  return useCallback(() => {
    const { distance, jobs } = runRef.current;
    const moved = distance > 0 && distance !== distanceAtReset.current;
    const reset = () => void resetSimulation();
    if (!hasRun.current && !moved && jobs === 0) {
      request(reset);
      return;
    }
    const withJobs = jobs > 0 ? ` and its ${jobs} ${jobs === 1 ? "job" : "jobs"}` : "";
    request(reset, { loses: `this run${withJobs}`, label: "Reset" });
  }, [request]);
}
