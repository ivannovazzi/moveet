import {
  createContext,
  useContext,
  useCallback,
  useMemo,
  useRef,
  useState,
  useEffect,
} from "react";
import type { Layer } from "@deck.gl/core";

// ─── Context for child layer registration ──────────────────────────

export interface DeckLayersContextValue {
  registerLayers: (id: string, layers: Layer[], order?: number) => void;
  /** Like `registerLayers`, but straight to deck.gl without a React render. */
  publishLayers: (id: string, layers: Layer[], order?: number) => void;
  unregisterLayers: (id: string) => void;
}

export const DeckLayersContext = createContext<DeckLayersContextValue>({
  registerLayers: () => {},
  publishLayers: () => {},
  unregisterLayers: () => {},
});

export function useDeckLayersContext() {
  return useContext(DeckLayersContext);
}

// ─── Hook for the DeckGLMap parent to manage registered layers ─────

/**
 * Orders below this render *under* the road network; everything at or above it
 * renders over it. The road `PathLayer`s are built inside `DeckGLMap` rather
 * than registered here, so without this band nothing could be drawn beneath
 * them — which is what the map ground needs.
 */
export const ROADS_ORDER = 5;

/** Default layer ordering — lower numbers render first (bottom). */
const LAYER_ORDER: Record<string, number> = {
  // The dots of the empty ground, which even the parks and the water cover.
  "map-dots": -1,
  // Water, parks and land use: what everything else lies on.
  land: 0,
  // The map's own ground: the density bloom and the honeycomb lattice, the one
  // thing that belongs under the roads.
  ground: 1,
  // Heat zones are areas: a wash under the roads, so that however many overlap
  // they never hide what drives there.
  "traffic-zones": 3,
  // Heat lies on the ground too: roads, names and lights are read over it.
  heatmap: 4,
  // So does the density plate, which stands in for the vehicles from far out.
  // Someone who asks for both sees the hexagons over the heat.
  "vehicle-density": 4.5,
  geofences: 10,
  "traffic-overlay": 20,
  // Optional 3D buildings: over what lies on the ground, which they stand on,
  // and under every label, route and vehicle.
  buildings: 21,
  "road-names": 22,
  breadcrumbs: 30,
  // Traffic lights from further out: with the POIs (45), under routes and vehicles.
  "signal-markers": 44,
  directions: 50,
  "selected-road": 55,
  "pending-dispatch": 60,
  // Names of geofences, apart from their areas (10): over the traffic, trails
  // and routes that cross them, or they cannot be read. Under what moves.
  "geofence-labels": 61,
  // Start points: configuration authored on the map, under live jobs and
  // vehicles so a unit spawning on one is never hidden by it.
  "start-points": 62,
  // Job stops sit just under the vehicle sprites: they are static geography the
  // units move against, and must never occlude a unit.
  jobs: 65,
  vehicles: 70,
  // Over the vehicles: the queue in front of a signal would cover it.
  "traffic-signals": 72,
  // Heatzone editing overlays sit above vehicles so handles/preview stay
  // grabbable; the committed zone fill stays low at "traffic-zones" (3).
  "heatzone-draw": 78,
  "heatzone-handles": 79,
  "geofence-draw": 80,
  // The box a new map will be built from (Maps panel): a preview over
  // everything, since it describes the map itself rather than a feature on it.
  "map-area": 82,
};

/** Registered layers split around the road network. */
export interface RegisteredBands {
  /** Registered with an order below {@link ROADS_ORDER} — drawn under the roads. */
  under: Layer[];
  /** Everything else, drawn over the roads. */
  over: Layer[];
}

export function useDeckLayerManager() {
  const registryRef = useRef<Map<string, { layers: Layer[]; order: number }>>(new Map());
  const [, setRevision] = useState(0);
  const rebuildScheduled = useRef(false);
  /**
   * Hands the current layers to deck.gl, set by the component that owns the
   * deck. Returns false while there is no deck to hand them to.
   */
  const pushRef = useRef<() => boolean>(() => false);

  /**
   * The layers as they are now. Always read from the registry and never from
   * state: a layer published between two React renders would otherwise be
   * replaced by its predecessor on the next one.
   */
  const readLayers = useCallback((): RegisteredBands => {
    const entries = Array.from(registryRef.current.values());
    entries.sort((a, b) => a.order - b.order);
    const bands: RegisteredBands = { under: [], over: [] };
    for (const { layers, order } of entries) {
      (order < ROADS_ORDER ? bands.under : bands.over).push(...layers);
    }
    return bands;
  }, []);

  // Batched rebuild: multiple register/unregister calls in the same microtask
  // (e.g. effect cleanup + setup) produce only ONE state update, preventing
  // infinite re-render loops during zoom/pan.
  const scheduleRebuild = useCallback(() => {
    if (rebuildScheduled.current) return;
    rebuildScheduled.current = true;
    queueMicrotask(() => {
      rebuildScheduled.current = false;
      setRevision((revision) => revision + 1);
    });
  }, []);

  const registerLayers = useCallback(
    (id: string, layers: Layer[], order?: number) => {
      registryRef.current.set(id, {
        layers,
        order: order ?? LAYER_ORDER[id] ?? 100,
      });
      scheduleRebuild();
    },
    [scheduleRebuild]
  );

  const publishLayers = useCallback(
    (id: string, layers: Layer[], order?: number) => {
      registryRef.current.set(id, {
        layers,
        order: order ?? LAYER_ORDER[id] ?? 100,
      });
      if (!pushRef.current()) scheduleRebuild();
    },
    [scheduleRebuild]
  );

  const unregisterLayers = useCallback(
    (id: string) => {
      registryRef.current.delete(id);
      scheduleRebuild();
    },
    [scheduleRebuild]
  );

  // Stable identity — a fresh object every render would re-render every
  // context consumer (each registered layer component) on every map render.
  const contextValue: DeckLayersContextValue = useMemo(
    () => ({ registerLayers, publishLayers, unregisterLayers }),
    [registerLayers, publishLayers, unregisterLayers]
  );

  return { registeredLayers: readLayers(), readLayers, pushRef, contextValue };
}

// ─── Hook for child components to register their layers ────────────

export function useRegisterLayers(id: string, layers: Layer[], order?: number) {
  const { registerLayers, unregisterLayers } = useDeckLayersContext();

  useEffect(() => {
    registerLayers(id, layers, order);
    return () => unregisterLayers(id);
    // We intentionally depend on the layers array reference so re-registration
    // happens when the caller provides new layer instances.
  }, [id, layers, order, registerLayers, unregisterLayers]);
}

/**
 * For layers that change every animation frame: returns a function that puts
 * them on the map without rendering anything in React. It is stable, and the
 * layers are taken off again on unmount.
 */
export function useLayerPublisher(id: string, order?: number): (layers: Layer[]) => void {
  const { publishLayers, unregisterLayers } = useDeckLayersContext();

  useEffect(() => () => unregisterLayers(id), [id, unregisterLayers]);

  return useCallback(
    (layers: Layer[]) => publishLayers(id, layers, order),
    [id, order, publishLayers]
  );
}
