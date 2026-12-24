import { useEffect, useSyncExternalStore } from "react";

/**
 * Since when the screen has been showing old data, in epoch milliseconds, or
 * null while it is live.
 *
 * When the simulator goes away every vehicle keeps its last speed, and "Moving"
 * keeps being printed for something nobody has heard from. Whatever states a
 * live fact reads this and says so instead. A module store, like `mapInsets`:
 * the readers are rows and badges all over the tree, and none of them should
 * need a prop threaded down to know the connection is gone.
 */
let staleSince: number | null = null;
const listeners = new Set<() => void>();

export function setStaleSince(since: number | null): void {
  if (staleSince === since) return;
  staleSince = since;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useStaleSince(): number | null {
  return useSyncExternalStore(
    subscribe,
    () => staleSince,
    () => null
  );
}

/** Marks the data stale for as long as `stale` is true. Mounted once, by App. */
export function useTrackStaleData(stale: boolean): void {
  useEffect(() => {
    if (!stale) return;
    setStaleSince(Date.now());
    return () => setStaleSince(null);
  }, [stale]);
}

/** The moment the data stopped, as a wall-clock time. */
export function formatStaleSince(since: number): string {
  return new Date(since).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
