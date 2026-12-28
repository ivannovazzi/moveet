import { useCallback, useEffect, useRef, useState } from "react";
import type { HealthResponse, ConfigResponse } from "./adapterClient";
import * as api from "./adapterClient";
import { pluginName } from "./pluginName";
import client from "@/utils/client";
import { toast, toErrorMessage } from "@/lib/toast";

export type AdapterStatus = "healthy" | "unhealthy" | "unreachable";

export function getBadgeStatus(health: HealthResponse | null): AdapterStatus {
  if (!health) return "unreachable";
  const sourceOk = !health.source || health.source.healthy;
  const sinksOk = health.sinks.every((s) => s.healthy);
  return sourceOk && sinksOk ? "healthy" : "unhealthy";
}

/** How often the adapter is asked how it is, with its settings open and closed. */
const POLL_OPEN_MS = 5_000;
const POLL_CLOSED_MS = 30_000;
/** The longest wait between two questions while nothing answers. */
const MAX_WAIT_OPEN_MS = 60_000;
const MAX_WAIT_CLOSED_MS = 300_000;

interface AdapterState {
  health: HealthResponse | null;
  config: ConfigResponse | null;
  loading: boolean;
  error: string | null;
  /**
   * Nothing has ever answered: most setups run without an adapter, so that is
   * how things are rather than a failure. An adapter that answered and then
   * stopped is one.
   */
  missing: boolean;
}

export function useAdapterConfig(isOpen: boolean) {
  const [state, setState] = useState<AdapterState>({
    health: null,
    config: null,
    loading: false,
    error: null,
    missing: false,
  });
  /** Questions in a row that got no answer. */
  const failures = useRef(0);
  const seen = useRef(false);

  const fetchHealth = useCallback(async () => {
    try {
      const health = await api.getHealth();
      failures.current = 0;
      seen.current = true;
      setState((prev) => ({
        ...prev,
        health,
        error: null,
        missing: false,
        config:
          prev.config && prev.config.realism && health.realism
            ? {
                ...prev.config,
                realism: { ...prev.config.realism, status: health.realism },
              }
            : prev.config,
      }));
    } catch {
      failures.current += 1;
      const missing = !seen.current;
      const error = missing ? null : "The adapter does not answer.";
      setState((prev) =>
        prev.health === null && prev.error === error && prev.missing === missing
          ? prev
          : { ...prev, health: null, error, missing }
      );
    }
  }, []);

  const fetchConfig = useCallback(async () => {
    try {
      setState((prev) => ({ ...prev, loading: true }));
      const config = await api.getConfig();
      setState((prev) => ({
        ...prev,
        config,
        health: config.status,
        loading: false,
        error: null,
      }));
    } catch {
      setState((prev) => ({
        ...prev,
        loading: false,
        error: "The adapter's settings could not be read.",
      }));
    }
  }, []);

  // Asked more often while its settings are open, and less and less while
  // nothing answers.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      await fetchHealth();
      if (stopped) return;
      const every = isOpen ? POLL_OPEN_MS : POLL_CLOSED_MS;
      const longest = isOpen ? MAX_WAIT_OPEN_MS : MAX_WAIT_CLOSED_MS;
      timer = setTimeout(() => void poll(), Math.min(every * 2 ** failures.current, longest));
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [isOpen, fetchHealth]);

  // The full configuration, once its settings are open and there is an adapter
  // to ask. That can be later than the opening.
  const reachable = state.health !== null;
  useEffect(() => {
    if (isOpen && reachable) void fetchConfig();
  }, [isOpen, reachable, fetchConfig]);

  /** Resolves to why the adapter refused, or nothing when it is done. */
  const setSource = useCallback(
    async (type: string, config?: Record<string, unknown>): Promise<string | undefined> => {
      setState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const res = await api.setSource(type, config);
        setState((prev) => ({ ...prev, health: res.status, loading: false }));
        await fetchConfig();
        // Reset simulator so it re-fetches vehicles from the new source
        await client.reset();
        toast.success(`Source set to ${pluginName(res.status.availableSources, type)}`);
      } catch (e) {
        const message = toErrorMessage(e, "Failed to set source");
        setState((prev) => ({ ...prev, loading: false, error: message }));
        toast.error(message);
        return message;
      }
    },
    [fetchConfig]
  );

  /** Resolves to why the adapter refused, or nothing when it is done. */
  const addSink = useCallback(
    async (type: string, config?: Record<string, unknown>): Promise<string | undefined> => {
      setState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const res = await api.addSink(type, config);
        setState((prev) => ({ ...prev, health: res.status, loading: false }));
        await fetchConfig();
        toast.success(`${pluginName(res.status.availableSinks, type)} sink added`);
      } catch (e) {
        const message = toErrorMessage(e, "Failed to add sink");
        setState((prev) => ({ ...prev, loading: false, error: message }));
        toast.error(message);
        return message;
      }
    },
    [fetchConfig]
  );

  const removeSink = useCallback(
    async (type: string) => {
      setState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const res = await api.removeSink(type);
        setState((prev) => ({ ...prev, health: res.status, loading: false }));
        await fetchConfig();
        toast.success(`${pluginName(res.status.availableSinks, type)} sink removed`);
      } catch (e) {
        const message = toErrorMessage(e, "Failed to remove sink");
        setState((prev) => ({ ...prev, loading: false, error: message }));
        toast.error(message);
      }
    },
    [fetchConfig]
  );

  const setRealism = useCallback(
    async (realismConfig: Record<string, unknown>) => {
      setState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        await api.setRealism(realismConfig);
        await fetchConfig();
        setState((prev) => ({ ...prev, loading: false }));
        toast.success("Realism settings updated");
      } catch (e) {
        const message = toErrorMessage(e, "Failed to set realism");
        setState((prev) => ({ ...prev, loading: false, error: message }));
        toast.error(message);
      }
    },
    [fetchConfig]
  );

  return {
    health: state.health,
    config: state.config,
    loading: state.loading,
    error: state.error,
    missing: state.missing,
    /** Asks now rather than at the next poll. */
    retry: fetchHealth,
    status: getBadgeStatus(state.health),
    setSource,
    addSink,
    removeSink,
    setRealism,
  };
}
