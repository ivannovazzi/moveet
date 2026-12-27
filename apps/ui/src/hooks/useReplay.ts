import { useState, useRef, useCallback } from "react";
import client from "@/utils/client";
import { announceWorldChange } from "@/data/worldChange";
import { failureText } from "@/utils/request";
import { runMutation } from "@/utils/runMutation";
import { toast } from "@/lib/toast";
import type { ReplayStatus } from "@/types";
import { useSnapshot } from "./useSnapshot";

/**
 * The simulator carries on with the run it stopped for the replay. When there
 * was none, or someone paused it meanwhile, nothing moves: say why.
 */
async function sayIfPaused(): Promise<void> {
  const { data } = await client.getStatus();
  if (data && !data.running) toast.info("Replay ended. The simulation is paused.");
}

export function useReplay() {
  const [replayStatus, setReplayStatus] = useState<ReplayStatus>({
    mode: "live",
  });
  const [error, setError] = useState<string | null>(null);

  const mode = useRef<ReplayStatus["mode"]>("live");
  /** Returns whether it ended a replay. */
  const handle = (data: ReplayStatus) => {
    const changed = mode.current !== data.mode;
    mode.current = data.mode;
    setReplayStatus(data);
    if (changed) announceWorldChange(data.mode === "replay" ? "replay-started" : "replay-ended");
    return changed && data.mode === "live";
  };
  useSnapshot({
    fetch: client.getReplayStatus,
    receive: ({ data }) => {
      if (data) handle(data);
    },
    listen: () => {
      const onStatus = (data: ReplayStatus) => {
        if (handle(data)) void sayIfPaused();
      };
      client.onReplayStatus(onStatus);
      return () => client.offReplayStatus(onStatus);
    },
  });

  const startReplay = useCallback(async (file: string, speed?: number) => {
    const res = await runMutation("useReplay: startReplay", setError, () =>
      client.startReplay(file, speed)
    );
    if (res.error) toast.error(failureText("Could not start the replay. ", res));
  }, []);

  const pauseReplay = useCallback(async () => {
    await runMutation("useReplay: pauseReplay", setError, client.pauseReplay);
  }, []);

  const resumeReplay = useCallback(async () => {
    await runMutation("useReplay: resumeReplay", setError, client.resumeReplay);
  }, []);

  const stopReplay = useCallback(async () => {
    await runMutation("useReplay: stopReplay", setError, client.stopReplay);
  }, []);

  const seekReplay = useCallback(async (timestamp: number) => {
    await runMutation("useReplay: seekReplay", setError, () => client.seekReplay(timestamp));
  }, []);

  const setReplaySpeed = useCallback(async (speed: number) => {
    await runMutation("useReplay: setReplaySpeed", setError, () => client.setReplaySpeed(speed));
  }, []);

  return {
    replayStatus,
    startReplay,
    pauseReplay,
    resumeReplay,
    stopReplay,
    seekReplay,
    setReplaySpeed,
    error,
  };
}
