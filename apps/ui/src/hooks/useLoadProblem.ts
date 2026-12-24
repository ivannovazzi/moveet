import { useCallback, useEffect, useRef, useState } from "react";
import client from "@/utils/client";
import { config } from "@/utils/config";

/**
 * Why the first load is taking long.
 *
 * - `unreachable`: nothing answers at the simulator's address.
 * - `blocked`: something answers, but the browser may not read it. In practice
 *   the page's origin is missing from the simulator's `CORS_ORIGINS`.
 * - `unauthorized`: the simulator wants a token this build does not have.
 * - `slow`: the simulator answers and the map is simply still on its way.
 */
export type LoadProblem = "unreachable" | "blocked" | "unauthorized" | "slow";

/** How long a load may take before the page explains itself. */
export const LOAD_PATIENCE_MS = 5000;
/** Pause between two checks while the map has not loaded. */
export const LOAD_PROBE_MS = 2000;

type Probe = "ok" | Exclude<LoadProblem, "slow">;

async function probe(): Promise<Probe> {
  const res = await client.getStatus();
  if (!res.error) return "ok";
  if (res.status === 401 || res.status === 403) return "unauthorized";
  // Any other status is still an answer.
  if (res.status !== undefined) return "ok";
  try {
    // A `no-cors` request resolves, unreadable, whenever a server is there,
    // which is what separates a refused origin from a dead address.
    await fetch(`${config.apiUrl}/health`, { mode: "no-cors" });
    return "blocked";
  } catch {
    return "unreachable";
  }
}

export interface LoadProblemState {
  /** Null until `LOAD_PATIENCE_MS` has passed, and once loaded. */
  problem: LoadProblem | null;
  /** Check again now. */
  retry: () => void;
}

/**
 * Watches the simulator while `loading` is true, and calls `onRecovered` when
 * it answers after having failed to.
 *
 * The data hooks retry for ever on their own, silently and with a growing
 * delay, so on their own they neither say what is wrong nor react quickly when
 * it is fixed. This is the part that does both.
 */
export function useLoadProblem(loading: boolean, onRecovered: () => void): LoadProblemState {
  const [patienceOver, setPatienceOver] = useState(false);
  const [last, setLast] = useState<Probe | null>(null);
  const recoveredRef = useRef(onRecovered);
  recoveredRef.current = onRecovered;
  const checkRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!loading) return;
    let live = true;
    let failed = false;
    let round = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLast(null);
    setPatienceOver(false);
    const patience = setTimeout(() => setPatienceOver(true), LOAD_PATIENCE_MS);

    const check = async () => {
      clearTimeout(timer);
      round += 1;
      const mine = round;
      const result = await probe();
      // A newer check (Retry) or an unmount has made this answer irrelevant.
      if (!live || mine !== round) return;
      setLast(result);
      if (result !== "ok") failed = true;
      else if (failed) {
        failed = false;
        recoveredRef.current();
      }
      timer = setTimeout(() => void check(), LOAD_PROBE_MS);
    };
    checkRef.current = () => void check();
    void check();

    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(patience);
      checkRef.current = () => {};
    };
  }, [loading]);

  const retry = useCallback(() => checkRef.current(), []);
  const problem =
    loading && patienceOver ? (last === "ok" ? "slow" : (last ?? "unreachable")) : null;
  return { problem, retry };
}
