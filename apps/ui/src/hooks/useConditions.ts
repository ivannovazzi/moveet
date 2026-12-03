import { useCallback, useEffect, useRef, useState } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { nextBoundary } from "@/lib/conditions";
import type { ConditionDTO, ConditionSpec } from "@moveet/shared-types";

/** Slack after a boundary so the phase check lands on the far side of it. */
const BOUNDARY_SLACK_MS = 50;

export interface UseConditions {
  conditions: ConditionDTO[];
  /** True until the first snapshot lands. */
  loading: boolean;
  error: string | null;
  /**
   * Epoch ms of the last time a condition crossed a start or end on its own.
   * The simulator does not broadcast a delayed condition starting, so anything
   * derived from "which conditions are active" keys on this as well as on the
   * list.
   */
  clock: number;
  create: (spec: ConditionSpec) => Promise<ConditionDTO | null>;
  /** Ends one condition now (for a park condition: resume). */
  remove: (id: string) => Promise<boolean>;
  clear: () => Promise<void>;
}

/**
 * The simulator's live conditions: a REST snapshot, then the whole list on
 * every `conditions` frame (create, remove, expiry, from any source).
 *
 * Conditions survive a simulation reset, so `reset` does not refetch; a
 * reconnect does, since frames sent while the socket was down are lost.
 */
export function useConditions(): UseConditions {
  const [conditions, setConditions] = useState<ConditionDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    const load = () => {
      client
        .getConditions()
        .then((res) => {
          if (!mounted.current) return;
          if (res.error || !res.data) {
            setError(res.error ?? "Failed to load conditions");
            return;
          }
          setConditions(res.data);
          setError(null);
        })
        .finally(() => {
          if (mounted.current) setLoading(false);
        });
    };

    load();

    const onList = (list: ConditionDTO[]) => {
      setConditions(list);
      setError(null);
    };
    client.onConditions(onList);
    client.onConnect(load);

    return () => {
      mounted.current = false;
      client.offConditions(onList);
      client.offConnect(load);
    };
  }, []);

  // Wake at the next start or end so "active" flips without a frame.
  useEffect(() => {
    // `clock` is the last boundary handled; never re-arm for one at or before it.
    const now = Math.max(Date.now(), clock);
    const next = nextBoundary(conditions, now);
    if (next === undefined) return;
    const timer = setTimeout(() => setClock(Date.now()), next - now + BOUNDARY_SLACK_MS);
    return () => clearTimeout(timer);
  }, [conditions, clock]);

  const create = useCallback(async (spec: ConditionSpec) => {
    const res = await client.createCondition(spec);
    if (res.error || !res.data) {
      const message = res.error ?? "Failed to create condition";
      setError(message);
      toast.error(message);
      return null;
    }
    setError(null);
    const created = res.data;
    // Upsert at once; the broadcast that follows carries the same list.
    setConditions((prev) => (prev.some((c) => c.id === created.id) ? prev : [...prev, created]));
    return created;
  }, []);

  const remove = useCallback(async (id: string) => {
    const res = await client.removeCondition(id);
    // 404: it already ended (expired, or someone else removed it). The
    // operator's intent is met, so drop it locally rather than shout.
    if (res.error && res.status !== 404) {
      setError(res.error);
      toast.error(res.error);
      return false;
    }
    setError(null);
    setConditions((prev) => prev.filter((c) => c.id !== id));
    return true;
  }, []);

  const clear = useCallback(async () => {
    const res = await client.clearConditions();
    if (res.error) {
      setError(res.error);
      toast.error(res.error);
      return;
    }
    setError(null);
    setConditions([]);
    const removed = res.data?.removed ?? 0;
    toast.success(`Cleared ${removed} condition${removed === 1 ? "" : "s"}`);
  }, []);

  return { conditions, loading, error, clock, create, remove, clear };
}
