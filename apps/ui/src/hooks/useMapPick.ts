import { useCallback, useRef, useState } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { toLatLng } from "@/utils/coordinates";
import type { IncidentType, Position } from "@/types";

/**
 * What the next map click is for. One tool, six answers:
 *  - `relocate`: move this vehicle there now (`POST /vehicles/:id/relocate`);
 *  - `start-point`: add a start point there;
 *  - `start-point-move`: move an existing start point there;
 *  - `start-destination`: set an existing start point's first destination;
 *  - `incident`: put an incident of this type there;
 *  - `scenario-point`: fill in a coordinate of the scenario being edited.
 */
export type MapPickPurpose =
  | { kind: "relocate"; vehicleId: string; vehicleName: string }
  | { kind: "start-point" }
  | { kind: "start-point-move"; key: string }
  | { kind: "start-destination"; key: string }
  | {
      kind: "incident";
      incidentType: IncidentType;
      /** Receives `[lat, lng]`. */
      onPick: (position: Position) => void;
    }
  | {
      kind: "scenario-point";
      /** Which field asked, so that field can show it is waiting. */
      key: string;
      /** Receives `[lat, lng]`. */
      onPick: (position: Position) => void;
    };

export type MapPickKind = MapPickPurpose["kind"];

/** A refused relocation, kept so the vehicle card can say why. */
export interface RelocateError {
  vehicleId: string;
  message: string;
  /** 409: the vehicle is on a job. 400: the point is outside the road network. */
  status?: number;
}

export interface MapPick {
  purpose: MapPickPurpose | null;
  active: boolean;
  /** A relocation is in flight. */
  busy: boolean;
  /** The last refused relocation, until the next attempt or a dismiss. */
  relocateError: RelocateError | null;
  start: (purpose: MapPickPurpose) => void;
  cancel: () => void;
  dismissError: () => void;
  /**
   * Feeds a map click (deck.gl `[lng, lat]`) into the pick. Returns true when
   * it consumed the click.
   */
  handleMapClick: (position: Position) => boolean;
}

export interface UseMapPickOptions {
  /** A start point placed at `[lat, lng]`. */
  onAddStartPoint: (position: Position) => void;
  onMoveStartPoint: (key: string, position: Position) => void;
  onSetStartDestination: (key: string, position: Position) => void;
}

/**
 * One-click point picking over the map. Kept apart from the job draft (two
 * clicks, creates a job) and dispatch (needs a vehicle selection first): this
 * answers a single "where?" for whoever asked.
 *
 * A relocation refused with 400 (outside the road network) keeps the pick
 * open, because the fix is another click. Any other refusal (409: on a job)
 * closes it, because no click can fix that; the reason stays on
 * `relocateError` for the vehicle card.
 */
export function useMapPick({
  onAddStartPoint,
  onMoveStartPoint,
  onSetStartDestination,
}: UseMapPickOptions): MapPick {
  const [purpose, setPurpose] = useState<MapPickPurpose | null>(null);
  const [busy, setBusy] = useState(false);
  const [relocateError, setRelocateError] = useState<RelocateError | null>(null);

  const purposeRef = useRef(purpose);
  purposeRef.current = purpose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const handlersRef = useRef({ onAddStartPoint, onMoveStartPoint, onSetStartDestination });
  handlersRef.current = { onAddStartPoint, onMoveStartPoint, onSetStartDestination };

  const start = useCallback((next: MapPickPurpose) => {
    setRelocateError(null);
    setPurpose(next);
  }, []);

  const cancel = useCallback(() => setPurpose(null), []);
  const dismissError = useCallback(() => setRelocateError(null), []);

  const relocate = useCallback(async (vehicleId: string, name: string, position: Position) => {
    setBusy(true);
    setRelocateError(null);
    const res = await client.relocateVehicle(vehicleId, { position });
    setBusy(false);
    if (!res.error) {
      setPurpose(null);
      toast.success(`${name} relocated`);
      return;
    }
    setRelocateError({ vehicleId, message: res.error, status: res.status });
    if (res.status === 400) {
      toast.error(`Outside the road network. Pick another point for ${name}.`);
      return;
    }
    setPurpose(null);
    toast.error(res.status === 409 ? `${name} is on a job; cancel the job first` : res.error);
  }, []);

  const handleMapClick = useCallback(
    (position: Position): boolean => {
      const current = purposeRef.current;
      if (!current) return false;
      // A click while the last one is still in flight is swallowed, not queued.
      if (busyRef.current) return true;
      const point = toLatLng(position);
      const handlers = handlersRef.current;
      switch (current.kind) {
        case "relocate":
          void relocate(current.vehicleId, current.vehicleName, point);
          return true;
        case "start-point":
          handlers.onAddStartPoint(point);
          break;
        case "start-point-move":
          handlers.onMoveStartPoint(current.key, point);
          break;
        case "start-destination":
          handlers.onSetStartDestination(current.key, point);
          break;
        case "incident":
        case "scenario-point":
          current.onPick(point);
          break;
      }
      setPurpose(null);
      return true;
    },
    [relocate]
  );

  return {
    purpose,
    active: purpose !== null,
    busy,
    relocateError,
    start,
    cancel,
    dismissError,
    handleMapClick,
  };
}
