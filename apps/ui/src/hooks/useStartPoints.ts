import { useCallback, useEffect, useRef, useState } from "react";
import client from "@/utils/client";
import { onWorldChange } from "@/data/worldChange";
import { toast } from "@/lib/toast";
import type { Position, StartPoint } from "@moveet/shared-types";

/** Spread a new point starts with: enough to keep vehicles off one node. */
export const DEFAULT_SPREAD_METERS = 200;

/** A start point being edited, with a client-side key for lists and the map. */
export interface StartPointDraft extends StartPoint {
  key: string;
}

export interface UseStartPoints {
  /** The list as last saved on the simulator. */
  saved: StartPoint[];
  /** The list being edited. Equal to `saved` until something changes. */
  draft: StartPointDraft[];
  selectedKey: string | null;
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  /** The last load or save failure, verbatim (a 400 names each bad point). */
  error: string | null;
  /** Adds an `all` point at `position` ([lat, lng]) and selects it. */
  add: (position: Position) => void;
  update: (key: string, patch: Partial<StartPoint>) => void;
  remove: (key: string) => void;
  select: (key: string | null) => void;
  save: () => Promise<boolean>;
  revert: () => void;
}

let nextKey = 1;
function withKeys(points: StartPoint[]): StartPointDraft[] {
  return points.map((p) => ({ ...p, key: `sp${nextKey++}` }));
}

/** The wire shape: no client key, and no empty selector lists. */
export function toStartPoint({ key: _key, ...point }: StartPointDraft): StartPoint {
  const out: StartPoint = { ...point };
  if (!out.vehicleIds?.length) delete out.vehicleIds;
  if (!out.vehicleTypes?.length) delete out.vehicleTypes;
  if (!out.all) delete out.all;
  if (out.heading === undefined) delete out.heading;
  if (out.destination === undefined) delete out.destination;
  if (out.spreadMeters === undefined) delete out.spreadMeters;
  return out;
}

/**
 * The start-point list, edited as a draft and saved whole (`PUT` replaces the
 * list). A save applies to vehicles placed from then on: the next reset or a
 * scenario spawn, not the vehicles already on the map.
 */
export function useStartPoints(): UseStartPoints {
  const [saved, setSaved] = useState<StartPoint[]>([]);
  const [draft, setDraft] = useState<StartPointDraft[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    mounted.current = true;
    const load = () => {
      client
        .getStartPoints()
        .then((res) => {
          if (!mounted.current) return;
          if (res.error || !res.data) {
            setError(res.error ?? "Failed to load start points");
            return;
          }
          setSaved(res.data.startPoints);
          // A reconnect must not throw away edits in progress.
          if (!dirtyRef.current) setDraft(withKeys(res.data.startPoints));
          setError(null);
        })
        .finally(() => {
          if (mounted.current) setLoading(false);
        });
    };
    load();
    client.onConnect(load);
    // Points lie on the map they were placed on, the unsaved ones included.
    const stopWatching = onWorldChange((change) => {
      if (change !== "map") return;
      setSaved([]);
      setDraft([]);
      setSelectedKey(null);
      setDirty(false);
      dirtyRef.current = false;
      load();
    });
    return () => {
      mounted.current = false;
      stopWatching();
      client.offConnect(load);
    };
  }, []);

  const add = useCallback((position: Position) => {
    const [point] = withKeys([{ all: true, position, spreadMeters: DEFAULT_SPREAD_METERS }]);
    setDraft((prev) => [...prev, point]);
    setSelectedKey(point.key);
    setDirty(true);
  }, []);

  const update = useCallback((key: string, patch: Partial<StartPoint>) => {
    setDraft((prev) => prev.map((p) => (p.key === key ? { ...p, ...patch } : p)));
    setDirty(true);
  }, []);

  const remove = useCallback((key: string) => {
    setDraft((prev) => prev.filter((p) => p.key !== key));
    setSelectedKey((prev) => (prev === key ? null : prev));
    setDirty(true);
  }, []);

  const draftRef = useRef(draft);
  draftRef.current = draft;

  const save = useCallback(async () => {
    setSaving(true);
    const res = await client.setStartPoints(draftRef.current.map(toStartPoint));
    if (!mounted.current) return false;
    setSaving(false);
    if (res.error || !res.data) {
      const message = res.error ?? "Failed to save start points";
      setError(message);
      toast.error(message);
      return false;
    }
    setError(null);
    setSaved(res.data.startPoints);
    setDraft(withKeys(res.data.startPoints));
    setSelectedKey(null);
    setDirty(false);
    const n = res.data.startPoints.length;
    toast.success(
      n === 0
        ? "Start points cleared: vehicles spawn at random again"
        : `${n} start point${n === 1 ? "" : "s"} saved; they apply from the next reset`
    );
    return true;
  }, []);

  const savedRef = useRef(saved);
  savedRef.current = saved;
  const revert = useCallback(() => {
    setDraft(withKeys(savedRef.current));
    setSelectedKey(null);
    setDirty(false);
    setError(null);
  }, []);

  return {
    saved,
    draft,
    selectedKey,
    dirty,
    loading,
    saving,
    error,
    add,
    update,
    remove,
    select: setSelectedKey,
    save,
    revert,
  };
}
