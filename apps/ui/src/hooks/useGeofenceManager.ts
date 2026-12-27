import { useCallback, useEffect, useRef, useState } from "react";
import client from "@/utils/client";
import { onWorldChange } from "@/data/worldChange";
import { loadAndResync } from "@/utils/loadAndResync";
import { toast } from "@/lib/toast";
import { paced } from "@/utils/paced";
import { failureText } from "@/utils/request";
import { useFallingEdge } from "./useFallingEdge";
import type { GeoFence, GeoFenceEvent, CreateGeoFenceRequest } from "@moveet/shared-types";

/** Cap on retained geofence alert events (newest first). The panel says so. */
export const MAX_GEOFENCE_ALERTS = 200;

/**
 * Mode wiring: drawing no longer owns its own on/off boolean — the
 * interaction-mode union (useInteractionMode) is the single owner.
 */
export interface GeofenceManagerOptions {
  /** True while the interaction mode is `draw-geofence`. */
  drawingActive: boolean;
  /** Request entering draw mode (refused during replay by the mode hook). */
  onEnterDrawing: () => void;
  /** Request exiting to browse mode. */
  onExitDrawing: () => void;
}

/**
 * Geofencing domain state: fence CRUD (with optimistic updates), live alert
 * events from the WebSocket, and polygon-drawing UI state.
 */
export function useGeofenceManager({
  drawingActive,
  onEnterDrawing,
  onExitDrawing,
}: GeofenceManagerOptions) {
  const [fences, setFences] = useState<GeoFence[]>([]);
  const [alerts, setAlerts] = useState<GeoFenceEvent[]>([]);
  // Fence selection is deliberately panel-local (NOT part of vehicle/POI
  // selection): it only drives the map outline emphasis.
  const [selectedFenceId, setSelectedFenceId] = useState<string | undefined>(undefined);
  const [drawingVertexCount, setDrawingVertexCount] = useState(0);
  const [drawConfirmId, setDrawConfirmId] = useState(0);
  const [drawUndoId, setDrawUndoId] = useState(0);
  const [pendingPolygon, setPendingPolygon] = useState<[number, number][] | null>(null);

  /** Crossings of the live run, kept aside while a replay shows its own. */
  const liveAlerts = useRef<GeoFenceEvent[]>([]);
  /** Crossings not shown yet, newest first. */
  const waiting = useRef<GeoFenceEvent[]>([]);
  const [showWaiting] = useState(() =>
    paced(() => {
      const fresh = waiting.current;
      waiting.current = [];
      if (fresh.length > 0) setAlerts((prev) => [...fresh, ...prev].slice(0, MAX_GEOFENCE_ALERTS));
    })
  );

  // ─── Data loading ─────────────────────────────────────────────────
  /** A zone that is gone takes its alerts with it. */
  const dropAlertsOf = useCallback((gone: ReadonlySet<string>) => {
    if (gone.size === 0) return;
    const others = (list: GeoFenceEvent[]) => list.filter((alert) => !gone.has(alert.fenceId));
    setAlerts(others);
    liveAlerts.current = others(liveAlerts.current);
    waiting.current = others(waiting.current);
  }, []);
  const fencesRef = useRef(fences);
  fencesRef.current = fences;
  const receiveFences = useCallback(
    (next: GeoFence[]) => {
      const kept = new Set(next.map((fence) => fence.id));
      const gone = fencesRef.current.map((fence) => fence.id).filter((id) => !kept.has(id));
      setFences(next);
      dropAlertsOf(new Set(gone));
    },
    [dropAlertsOf]
  );

  useEffect(
    () =>
      loadAndResync(async () => {
        const { data } = await client.getGeofences();
        if (data) receiveFences(data);
        return data !== undefined;
      }),
    [receiveFences]
  );

  // Every change arrives as the whole list, whoever made it.
  useEffect(() => {
    client.onGeofences(receiveFences);
    return () => client.offGeofences(receiveFences);
  }, [receiveFences]);

  // Crossings belong to the run they happened in, and those a replay shows give
  // way to the live ones again when it ends. Zones and a half-drawn polygon
  // belong to the map they were made on. The list of zones itself is read again
  // by `loadAndResync`.
  const alertsRef = useRef(alerts);
  alertsRef.current = alerts;
  const cancelDrawingRef = useRef<(() => void) | null>(null);
  cancelDrawingRef.current = drawingActive ? onExitDrawing : null;
  useEffect(
    () =>
      onWorldChange((change) => {
        const missed = waiting.current;
        waiting.current = [];
        showWaiting.cancel();
        if (change === "replay-started") {
          liveAlerts.current = [...missed, ...alertsRef.current].slice(0, MAX_GEOFENCE_ALERTS);
          setAlerts([]);
          return;
        }
        if (change === "replay-ended") {
          setAlerts(liveAlerts.current);
          return;
        }
        setAlerts([]);
        liveAlerts.current = [];
        if (change !== "map") return;
        setFences([]);
        setSelectedFenceId(undefined);
        setPendingPolygon(null);
        cancelDrawingRef.current?.();
      }),
    [showWaiting]
  );

  // ─── Live alerts ──────────────────────────────────────────────────
  useEffect(() => {
    // Named handler so cleanup removes exactly this handler — offGeofenceEvent
    // without an argument would wipe handlers registered elsewhere.
    const handleGeofenceEvent = (event: GeoFenceEvent) => {
      waiting.current.unshift(event);
      showWaiting();
    };
    client.onGeofenceEvent(handleGeofenceEvent);
    return () => {
      client.offGeofenceEvent(handleGeofenceEvent);
      showWaiting.cancel();
    };
  }, [showWaiting]);

  // ─── Fence CRUD (optimistic) ──────────────────────────────────────
  const onFenceToggle = useCallback(
    async (id: string) => {
      const prev = fences;
      setFences((f) => f.map((x) => (x.id === id ? { ...x, active: !x.active } : x)));
      let failure = "Failed to toggle geofence";
      try {
        const res = await client.toggleGeofence(id);
        if (res.unconfirmed && res.error) failure = res.error;
        if (res.error) throw new Error(res.error);
      } catch {
        setFences(prev);
        console.warn(failure);
        toast.error(failure);
      }
    },
    [fences]
  );

  const onFenceDelete = useCallback(
    async (id: string) => {
      const prev = fences;
      setFences((f) => f.filter((x) => x.id !== id));
      setSelectedFenceId((sel) => (sel === id ? undefined : sel));
      let failure = "Failed to delete geofence";
      try {
        const res = await client.deleteGeofence(id);
        if (res.unconfirmed && res.error) failure = res.error;
        // Not there any more is what was asked for.
        if (res.error && res.status !== 404) throw new Error(res.error);
        dropAlertsOf(new Set([id]));
      } catch {
        setFences(prev);
        console.warn(failure);
        toast.error(failure);
      }
    },
    [fences, dropAlertsOf]
  );

  // ─── Selection ────────────────────────────────────────────────────
  /** Toggle map-side fence selection (click the same fence again to clear). */
  const onSelectFence = useCallback((id: string) => {
    setSelectedFenceId((prev) => (prev === id ? undefined : id));
  }, []);

  // ─── Drawing ──────────────────────────────────────────────────────
  const startDrawing = onEnterDrawing;

  const onDrawComplete = useCallback(
    (polygon: [number, number][]) => {
      setDrawingVertexCount(0);
      setPendingPolygon(polygon);
      onExitDrawing();
    },
    [onExitDrawing]
  );

  const onDrawCancel = useCallback(() => {
    setDrawingVertexCount(0);
    setPendingPolygon(null);
    onExitDrawing();
  }, [onExitDrawing]);

  // Draw mode can also end outside this hook (entering dispatch, a replay
  // starting, …) — GeofenceDrawTool discards its vertices when `active`
  // drops, so mirror that by zeroing the reported count on the falling edge.
  useFallingEdge(drawingActive, () => setDrawingVertexCount(0));

  const onConfirmDraw = useCallback(() => {
    setDrawConfirmId((n) => n + 1);
  }, []);

  /**
   * Ask the map tool to drop the last placed vertex. The ring lives in
   * `GeofenceDrawTool`, so this is a request (a bumped nonce), not a mutation —
   * the same shape as confirm.
   */
  const onUndoVertex = useCallback(() => {
    setDrawUndoId((n) => n + 1);
  }, []);

  const onCreateZone = useCallback((req: CreateGeoFenceRequest) => {
    client.createGeofence(req).then((response) => {
      if (response.error) {
        toast.error(failureText("Failed to create geofence: ", response));
      } else if (response.data) {
        const created = response.data;
        // The simulator's list may have brought it already.
        setFences((prev) => (prev.some((f) => f.id === created.id) ? prev : [...prev, created]));
        toast.success(`Geofence "${created.name}" created`);
      }
      setPendingPolygon(null);
    });
  }, []);

  const closePendingPolygon = useCallback(() => setPendingPolygon(null), []);

  return {
    fences,
    alerts,
    selectedFenceId,
    onSelectFence,
    /** Pass-through of the mode-derived flag so consumers keep one source. */
    drawingActive,
    drawingVertexCount,
    setDrawingVertexCount,
    drawConfirmId,
    drawUndoId,
    pendingPolygon,
    startDrawing,
    onFenceToggle,
    onFenceDelete,
    onDrawComplete,
    onDrawCancel,
    onConfirmDraw,
    onUndoVertex,
    onCreateZone,
    closePendingPolygon,
  };
}
