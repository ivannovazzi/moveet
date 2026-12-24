import { useState, useEffect, useCallback } from "react";
import client from "@/utils/client";
import { announceWorldChange } from "@/data/worldChange";
import { loadAndResync } from "@/utils/loadAndResync";
import { toast } from "@/lib/toast";
import type { ReplayStatus } from "@/types";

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

  useEffect(() => {
    let mode: ReplayStatus["mode"] = "live";
    const handler = (data: ReplayStatus) => {
      const changed = mode !== data.mode;
      mode = data.mode;
      setReplayStatus(data);
      if (changed) announceWorldChange(mode === "replay" ? "replay-started" : "replay-ended");
      return changed && mode === "live";
    };
    const onStatus = (data: ReplayStatus) => {
      if (handler(data)) void sayIfPaused();
    };
    client.onReplayStatus(onStatus);
    const stopResync = loadAndResync(async () => {
      const { data } = await client.getReplayStatus();
      if (data) handler(data);
      return data !== undefined;
    });

    return () => {
      stopResync();
      client.offReplayStatus(onStatus);
    };
  }, []);

  const startReplay = useCallback(async (file: string, speed?: number) => {
    setError(null);
    try {
      const res = await client.startReplay(file, speed);
      if (res.error) {
        setError(res.error);
        console.warn("useReplay: startReplay failed", res.error);
        toast.error(`Could not start the replay. ${res.error}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useReplay: startReplay failed", msg);
      toast.error(`Could not start the replay. ${msg}`);
    }
  }, []);

  const pauseReplay = useCallback(async () => {
    setError(null);
    try {
      const res = await client.pauseReplay();
      if (res.error) {
        setError(res.error);
        console.warn("useReplay: pauseReplay failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useReplay: pauseReplay failed", msg);
    }
  }, []);

  const resumeReplay = useCallback(async () => {
    setError(null);
    try {
      const res = await client.resumeReplay();
      if (res.error) {
        setError(res.error);
        console.warn("useReplay: resumeReplay failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useReplay: resumeReplay failed", msg);
    }
  }, []);

  const stopReplay = useCallback(async () => {
    setError(null);
    try {
      const res = await client.stopReplay();
      if (res.error) {
        setError(res.error);
        console.warn("useReplay: stopReplay failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useReplay: stopReplay failed", msg);
    }
  }, []);

  const seekReplay = useCallback(async (timestamp: number) => {
    setError(null);
    try {
      const res = await client.seekReplay(timestamp);
      if (res.error) {
        setError(res.error);
        console.warn("useReplay: seekReplay failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useReplay: seekReplay failed", msg);
    }
  }, []);

  const setReplaySpeed = useCallback(async (speed: number) => {
    setError(null);
    try {
      const res = await client.setReplaySpeed(speed);
      if (res.error) {
        setError(res.error);
        console.warn("useReplay: setReplaySpeed failed", res.error);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unknown error";
      setError(msg);
      console.warn("useReplay: setReplaySpeed failed", msg);
    }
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
