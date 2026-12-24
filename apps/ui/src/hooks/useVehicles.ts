import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import client from "../utils/client";
import type { Modifiers, Vehicle, VehicleDTO } from "../types";
import { vehicleStore } from "./vehicleStore";

export interface Filters {
  filter: string;
  visible: string[];
  selected?: string;
  hovered?: string;
}

export interface FiltersActions {
  onSelectVehicle: (id: string) => void;
  onUnselectVehicle: () => void;
  onHoverVehicle: (id: string) => void;
  onUnhoverVehicle: () => void;
  onFilterChange: (value: string) => void;
}

export function useFilters(): {
  filters: Filters;
} & FiltersActions {
  const [filters, setFilters] = useState<Filters>({
    filter: "",
    visible: [],
    selected: undefined,
    hovered: undefined,
  });

  const onSelectVehicle = useCallback((id: string) => {
    setFilters((prev) => ({
      ...prev,
      selected: prev.selected === id ? undefined : id,
      // Picking from the list replaces the list with the Inspector, so the row
      // never sees the pointer leave and its route would stay drawn for good.
      hovered: prev.hovered === id ? undefined : prev.hovered,
    }));
  }, []);

  const onUnselectVehicle = useCallback(() => {
    setFilters((prev) => ({ ...prev, selected: undefined }));
  }, []);

  const onHoverVehicle = useCallback((id: string) => {
    setFilters((prev) => ({ ...prev, hovered: id }));
  }, []);

  const onUnhoverVehicle = useCallback(() => {
    setFilters((prev) => ({ ...prev, hovered: undefined }));
  }, []);

  const onFilterChange = useCallback((value: string) => {
    setFilters((prev) => ({ ...prev, filter: value }));
  }, []);

  return {
    filters,
    onSelectVehicle,
    onUnselectVehicle,
    onHoverVehicle,
    onUnhoverVehicle,
    onFilterChange,
  };
}

/** Returns true when the DTO fields that affect rendering have changed. */
export function vehicleDTOChanged(prev: VehicleDTO, next: VehicleDTO): boolean {
  return (
    prev.position[0] !== next.position[0] ||
    prev.position[1] !== next.position[1] ||
    prev.heading !== next.heading ||
    prev.speed !== next.speed ||
    prev.name !== next.name ||
    prev.fleetId !== next.fleetId
  );
}

/**
 * Throttled React state for the vehicle list (control panel).
 * WS updates go into vehicleStore immediately; React hears about them
 * at most once per second to avoid whole-list re-renders.
 */
const REACT_THROTTLE_MS = 1000;

/** The store version React should be showing, and a way to replace the fleet. */
function useVehicleChanges(): [number, (vehicles: VehicleDTO[]) => void] {
  const [version, setVersion] = useState(() => vehicleStore.getVersion());

  // Wire up WS → vehicleStore (fast path, no React). JSON updates are queued
  // and applied atomically at the next store read so RAF/interval readers never
  // see a partially-applied batch; a binary frame is a whole batch already.
  useEffect(() => {
    client.onVehicle(
      (vehicle) => vehicleStore.enqueue(vehicle),
      (frame) => vehicleStore.applyFrame(frame)
    );
    return () => {
      client.offVehicle();
    };
  }, []);

  // Throttled React state sync (slow path for control panel)
  useEffect(() => {
    // Setting the same version again is a no-op, so an idle fleet costs nothing.
    const tick = () => setVersion(vehicleStore.getVersion());
    tick();
    const interval = setInterval(tick, REACT_THROTTLE_MS);
    return () => clearInterval(interval);
  }, []);

  const setVehicles = useCallback((vehicles: VehicleDTO[]) => {
    vehicleStore.replace(vehicles);
    setVersion(vehicleStore.getVersion());
  }, []);

  return [version, setVehicles];
}

/**
 * Bring `views` up to date with the store and return them in store order.
 *
 * There is one object per vehicle, updated in place, and a new array around
 * them each time. Cloning 10,000 vehicles every second for a list that shows a
 * dozen was most of what React's side of an update cost. It does mean that a
 * vehicle's identity says nothing about whether it changed: memoize on the
 * array, or copy the vehicle out of it.
 */
function syncViews(
  views: Map<string, Vehicle>,
  isVisible: (vehicle: Vehicle) => boolean
): Vehicle[] {
  const vehicles: Vehicle[] = [];
  for (const [id, slot] of vehicleStore.entries()) {
    let view = views.get(id);
    if (!view) {
      // selected/hovered are retained for type compatibility; they never
      // reflect live selection/hover.
      view = { position: [0, 0], selected: false, hovered: false } as unknown as Vehicle;
      views.set(id, view);
    }
    vehicleStore.read(slot, view);
    view.position.reverse(); // the store has [lat, lng], the UI wants [lng, lat]
    view.visible = isVisible(view);
    vehicles.push(view);
  }
  if (views.size > vehicles.length) {
    views.clear();
    for (const view of vehicles) views.set(view.id, view);
  }
  return vehicles;
}

interface UseVehicle extends FiltersActions {
  vehicles: Vehicle[];
  filters: Filters;
  modifiers: Modifiers;
  setVehicles: (vehicles: VehicleDTO[]) => void;
  setModifiers: React.Dispatch<React.SetStateAction<Modifiers>>;
}

export function useVehicles(): UseVehicle {
  const [version, setVehicles] = useVehicleChanges();
  const { filters, ...actions } = useFilters();
  const [modifiers, setModifiers] = useState<Modifiers>({
    showDirections: true,
    showHeatzones: false,
    showHeatmap: false,
    showVehicles: true,
    showPOIs: false,
    showSpeedLimits: false,
    showTrafficOverlay: true,
    showBreadcrumbs: false,
  });

  const lowerCaseFilter = useMemo(() => filters.filter.toLowerCase(), [filters.filter]);

  // Position swap + text/visibility filtering. Deliberately independent of
  // selection/hover: selecting or hovering a vehicle no longer re-maps the
  // whole array, so it can't fan re-renders into Heatmap/PendingDispatch/the
  // vehicle list. Live selection and hover are exposed as the scalar
  // `filters.selected`/`filters.hovered` and derived per-row by the consumers
  // that actually need them (the map reads them via refs; the list derives
  // them inline).
  const viewsRef = useRef(new Map<string, Vehicle>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` stands for the store's contents, which are read directly.
  const vehicles = useMemo(() => {
    const visibleSet = filters.visible.length > 0 ? new Set(filters.visible) : null;
    return syncViews(
      viewsRef.current,
      (vehicle) =>
        (visibleSet === null || visibleSet.has(vehicle.id)) &&
        (!lowerCaseFilter ||
          (vehicle.name ?? "").toLowerCase().includes(lowerCaseFilter) ||
          (vehicle.type ?? "").toLowerCase().includes(lowerCaseFilter))
    );
  }, [version, filters.visible, lowerCaseFilter]);

  return {
    vehicles,
    filters,
    setVehicles,
    ...actions,
    modifiers,
    setModifiers,
  };
}
