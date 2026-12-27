import { useCallback, useEffect, useRef } from "react";
import type { ApiResponse } from "@/types";
import { loadAndResync } from "@/utils/loadAndResync";

export interface SnapshotOptions<T> {
  fetch: () => Promise<ApiResponse<T>>;
  /** Takes in the answer, a refusal included. */
  receive: (res: ApiResponse<T>) => void;
  /** Logged with the reason when it cannot be read. */
  warning?: string;
  /**
   * Starts listening to the messages that keep it current, and returns the way
   * to stop. `reload` is for a message that says only that everything changed,
   * such as a reset. Called once, on mount.
   */
  listen?: (reload: () => Promise<void>) => () => void;
  /** Loads now and whenever the messages may have been missed. */
  resync?: (load: () => Promise<boolean>) => () => void;
}

/**
 * What the simulator holds, as read over REST and kept current by its messages:
 * read on mount, and again after a reconnect (see `loadAndResync`). The state
 * stays with the caller. Returns the way to read it again.
 */
export function useSnapshot<T>(options: SnapshotOptions<T>): () => Promise<void> {
  const latest = useRef(options);
  latest.current = options;
  const mounted = useRef(true);

  const load = useCallback(async (): Promise<boolean> => {
    let res: ApiResponse<T>;
    try {
      res = await latest.current.fetch();
    } catch (e) {
      res = { data: undefined, error: e instanceof Error ? e.message : "Unknown error" };
    }
    if (!mounted.current) return true;
    const { receive, warning } = latest.current;
    if (res.error && warning) console.warn(warning, res.error);
    receive(res);
    return !res.error;
  }, []);
  const reload = useCallback(async () => void (await load()), [load]);

  useEffect(() => {
    mounted.current = true;
    const { listen, resync = loadAndResync } = latest.current;
    const stopResync = resync(load);
    const stopListening = listen?.(reload);
    return () => {
      mounted.current = false;
      stopResync();
      stopListening?.();
    };
  }, [load, reload]);

  return reload;
}
