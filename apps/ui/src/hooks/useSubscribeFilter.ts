import { useEffect, useRef, useState } from "react";
import { signalsSubscribed, useSignalsWanted } from "@/Map/Signals/signalsStore";
import client from "@/utils/client";
import type { VehicleType } from "@/types";
import type { BoundingBox, SubscribeFilter } from "@moveet/shared-types";

/**
 * Centralizes all subscribe filter dimensions (fleet, type, bbox, and the
 * opt-in signal channel) into a single WebSocket subscribe call. Debounces to
 * coalesce rapid changes, and sends the filter again on every reconnect, which
 * the server starts without one.
 */
export function useSubscribeFilter(
  fleets: { id: string }[],
  hiddenFleetIds: Set<string>,
  hiddenVehicleTypes: Set<VehicleType>,
  bbox?: BoundingBox | null
): void {
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signals = useSignalsWanted();
  const [connects, setConnects] = useState(0);
  /** The connection the signal channel was last opened on; null while closed. */
  const signalsOpenOn = useRef<number | null>(null);

  useEffect(() => {
    const onConnect = () => setConnects((count) => count + 1);
    client.onConnect(onConnect);
    return () => client.offConnect(onConnect);
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    debounceRef.current = setTimeout(() => {
      const filter = buildFilter(fleets, hiddenFleetIds, hiddenVehicleTypes, bbox ?? null);
      client.subscribe(signals ? { ...filter, signals } : filter);
      // Only when the channel opens: it covers the whole map, so moving the
      // view leaves nothing to catch up on.
      if (signals && signalsOpenOn.current !== connects) signalsSubscribed();
      signalsOpenOn.current = signals ? connects : null;
    }, 150);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [hiddenFleetIds, hiddenVehicleTypes, fleets, bbox, signals, connects]);
}

const ALL_VEHICLE_TYPES: VehicleType[] = ["car", "truck", "motorcycle", "ambulance", "bus"];

function buildFilter(
  fleets: { id: string }[],
  hiddenFleetIds: Set<string>,
  hiddenVehicleTypes: Set<VehicleType>,
  bbox: BoundingBox | null
): SubscribeFilter | null {
  const hasFleetFilter = hiddenFleetIds.size > 0;
  const hasTypeFilter = hiddenVehicleTypes.size > 0;
  const hasBboxFilter = bbox !== null;

  // No filters active → null (receive everything)
  if (!hasFleetFilter && !hasTypeFilter && !hasBboxFilter) return null;

  const filter: SubscribeFilter = {};

  if (hasFleetFilter) {
    filter.fleetIds = fleets.map((f) => f.id).filter((id) => !hiddenFleetIds.has(id));
  }

  if (hasTypeFilter) {
    filter.vehicleTypes = ALL_VEHICLE_TYPES.filter((t) => !hiddenVehicleTypes.has(t));
  }

  if (hasBboxFilter) {
    filter.bbox = bbox;
  }

  return filter;
}
