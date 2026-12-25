import { useCallback, useRef, useState } from "react";
import client from "@/utils/client";
import { describeSendOutcome, sendVehicles } from "@/utils/sendVehicles";
import { toast } from "@/lib/toast";
import useContextMenu from "./useContextMenu";
import { DispatchState } from "./useDispatchState";
import type { DispatchFlow } from "./useDispatchFlow";
import { picksVehicles } from "@/Map/modeCursor";
import { isRoad } from "@/utils/typeGuards";
import { toLatLng, toMapPosition } from "@/utils/coordinates";
import type { IncidentType, POI, Position, Road, Vehicle } from "@/types";

interface UseMapInteractionsOptions {
  dispatch: DispatchFlow;
  vehicles: Vehicle[];
  /** Currently selected vehicle id (filters.selected). */
  selectedVehicleId?: string;
  onSelectVehicle: (id: string) => void;
  onUnselectVehicle: () => void;
  /** Stable callback from useIncidents. */
  createIncidentAtPosition: (lat: number, lng: number, type: IncidentType) => void;
  /**
   * Job placement click handler (`useJobDraft.handleMapClick`). Returns true
   * when it consumed the click.
   */
  onJobPlacementClick?: (position: Position) => boolean;
}

/**
 * Map/context-menu interaction state and callbacks: selected road/POI,
 * right-click destination, map clicks (incl. dispatch waypoint placement),
 * find-road/send-vehicle/directions actions, and incident creation.
 */
export function useMapInteractions({
  dispatch,
  vehicles,
  selectedVehicleId,
  onSelectVehicle,
  onUnselectVehicle,
  createIncidentAtPosition,
  onJobPlacementClick,
}: UseMapInteractionsOptions) {
  const [onContextClick, contextMenuXY, closeContextMenu] = useContextMenu();
  const [selectedItem, setSelectedItem] = useState<Road | POI | null>(null);
  const [destination, setDestination] = useState<Position | null>(null);

  const clearMap = useCallback(() => {
    closeContextMenu();
    setDestination(null);
    onUnselectVehicle();
    setSelectedItem(null);
  }, [closeContextMenu, onUnselectVehicle]);

  /** Clear selection state on simulation reset (does not touch the menu). */
  const resetSelection = useCallback(() => {
    setSelectedItem(null);
    setDestination(null);
    onUnselectVehicle();
  }, [onUnselectVehicle]);

  const onMapClick = useCallback(
    (_event?: React.MouseEvent, position?: Position) => {
      // Job placement is modal and wins: while it's on, the operator is
      // answering "where does this job start/end", not selecting anything.
      if (position && onJobPlacementClick?.(position)) return;

      if (
        dispatch.dispatchState === DispatchState.ROUTE &&
        position &&
        dispatch.selectedForDispatch.length > 0
      ) {
        dispatch.addWaypointForSelected(position, vehicles);
        return;
      }
      clearMap();
    },
    [clearMap, dispatch, vehicles, onJobPlacementClick]
  );

  const { dispatchState, onToggleVehicleForDispatch } = dispatch;
  /**
   * A click on a vehicle. While a dispatch is put together that is a choice of
   * who goes, not a wish to look closer: it is not selected, and the camera stays
   * where the operator is picking.
   */
  const onVehicleClick = useCallback(
    (id: string) => {
      if (picksVehicles("dispatch", dispatchState)) onToggleVehicleForDispatch(id);
      // On its way to the simulator: too late to change, and too early to look.
      else if (dispatchState !== DispatchState.DISPATCH) onSelectVehicle(id);
    },
    [dispatchState, onToggleVehicleForDispatch, onSelectVehicle]
  );

  const assignments = dispatch.assignments;
  const onContextMenuAddWaypoint = useCallback(() => {
    if (!destination) return;
    const assignedIds = new Set(assignments.map((a) => a.vehicleId));

    for (const id of dispatch.selectedForDispatch) {
      if (assignedIds.has(id)) {
        dispatch.onAddWaypoint(id, destination);
      }
    }

    const newAssignments = dispatch.selectedForDispatch
      .filter((id) => !assignedIds.has(id))
      .map((id) => {
        const vehicle = vehicles.find((v) => v.id === id);
        return {
          vehicleId: id,
          vehicleName: vehicle?.name ?? id,
          waypoints: [{ position: toLatLng(destination) as [number, number] }],
        };
      });

    if (newAssignments.length > 0) {
      dispatch.setAssignments((prev) => [...prev, ...newAssignments]);
    }

    closeContextMenu();
  }, [destination, assignments, dispatch, vehicles, closeContextMenu]);

  const onCreateIncident = useCallback(
    (type: IncidentType) => {
      if (!destination) return;
      const [lat, lng] = toLatLng(destination);
      createIncidentAtPosition(lat, lng, type);
      closeContextMenu();
    },
    [destination, createIncidentAtPosition, closeContextMenu]
  );

  // One request at a time: the search arrow stays under the pointer, and a
  // second press would only route the same vehicle again.
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  /** Send vehicles and report the outcome. Resolves true when any of them went. */
  const send = useCallback(
    async (position: Position, vehicleIds: string[], place: string, vehicleName?: string) => {
      if (sendingRef.current) return false;
      sendingRef.current = true;
      setSending(true);
      try {
        const outcome = await sendVehicles(position, vehicleIds);
        const { ok, message } = describeSendOutcome(outcome, vehicleName, place);
        if (ok) toast.success(message);
        else toast.error(message);
        return outcome.sent.length > 0;
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    []
  );

  const selectedVehicle = selectedVehicleId
    ? vehicles.find((v) => v.id === selectedVehicleId)
    : undefined;
  const targetId = selectedVehicle?.id;
  const targetName = selectedVehicle?.name;

  /**
   * The search bar's arrow: the selected vehicle goes to the picked road or
   * place. It stays selected, so the route it was given is there to see.
   */
  const onDestinationClick = useCallback(async () => {
    if (!selectedItem || !targetId) return;
    let position: Position | undefined;
    if (isRoad(selectedItem)) {
      const points = selectedItem.streets.flat();
      position = points[Math.floor(points.length / 2)];
    } else {
      // The simulator serves places as [lat, lng]; the map works in [lng, lat].
      position = toMapPosition(selectedItem.coordinates);
    }
    if (!position) return;
    const sent = await send(position, [targetId], selectedItem.name || "this point", targetName);
    if (sent) setSelectedItem(null);
  }, [selectedItem, targetId, targetName, send]);

  const onPointDestinationSingleClick = useCallback(async () => {
    closeContextMenu();
    if (!destination || !targetId) return;
    await send(destination, [targetId], "this point", targetName);
  }, [destination, targetId, targetName, send, closeContextMenu]);

  // ─── The whole fleet, behind a confirmation ─────────────────────
  // It replaces every route in the simulation, so the menu only asks. What was
  // asked about is what is sent, however the fleet changes meanwhile.
  const [sendAll, setSendAll] = useState<{ position: Position; vehicleIds: string[] } | null>(null);

  const onSendAllClick = useCallback(() => {
    closeContextMenu();
    if (!destination || vehicles.length === 0) return;
    setSendAll({ position: destination, vehicleIds: vehicles.map((v) => v.id) });
  }, [destination, vehicles, closeContextMenu]);

  const cancelSendAll = useCallback(() => setSendAll(null), []);

  const confirmSendAll = useCallback(async () => {
    if (!sendAll) return;
    const sent = await send(sendAll.position, sendAll.vehicleIds, "this point");
    if (sent) setSendAll(null);
  }, [sendAll, send]);

  const onFindRoadClick = useCallback(async () => {
    closeContextMenu();
    if (!destination) return;
    const road = await client.findRoad(destination);
    if (road.data) setSelectedItem(road.data);
    else toast.error(`Could not find the nearest road: ${road.error ?? "no answer"}`);
  }, [destination, closeContextMenu]);

  const onMapContextClick = useCallback(
    (e: React.MouseEvent, position: Position) => {
      setDestination(position);
      onContextClick(e);
    },
    [onContextClick]
  );

  return {
    // Context menu
    contextMenuXY,
    closeContextMenu,
    // Selection state
    selectedItem,
    setSelectedItem,
    // Actions
    resetSelection,
    onMapClick,
    onVehicleClick,
    onMapContextClick,
    onContextMenuAddWaypoint,
    onCreateIncident,
    onDestinationClick,
    onPointDestinationSingleClick,
    onSendAllClick,
    confirmSendAll,
    cancelSendAll,
    /** How many vehicles the open confirmation would move, or null when closed. */
    sendAllCount: sendAll ? sendAll.vehicleIds.length : null,
    /** A send is on its way to the simulator. */
    sending,
    onFindRoadClick,
  };
}
