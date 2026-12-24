import { useSyncExternalStore } from "react";
import type { BoundingBox } from "@moveet/shared-types";
import { useSubscribeFilter } from "@/hooks/useSubscribeFilter";
import type { Fleet, VehicleType } from "@/types";

let viewport: BoundingBox | null = null;
const listeners = new Set<() => void>();

/** Reports the visible part of the map. Changes on every frame of a pan. */
export function setViewport(bbox: BoundingBox | null): void {
  viewport = bbox;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Tells the simulator which vehicles this page shows. Renders nothing: it is a
 * component so that a pan re-renders this and not the app around it.
 */
export default function ViewportSubscription({
  fleets,
  hiddenFleetIds,
  hiddenVehicleTypes,
}: {
  fleets: Fleet[];
  hiddenFleetIds: Set<string>;
  hiddenVehicleTypes: Set<VehicleType>;
}) {
  const bbox = useSyncExternalStore(subscribe, () => viewport);
  useSubscribeFilter(fleets, hiddenFleetIds, hiddenVehicleTypes, bbox);
  return null;
}
