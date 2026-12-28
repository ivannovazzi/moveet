import { useSyncExternalStore } from "react";
import type { BoundingBox } from "@moveet/shared-types";
import { useSubscribeFilter } from "@/hooks/useSubscribeFilter";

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
 * Tells the simulator which part of the map this page shows. Renders nothing: it is a
 * component so that a pan re-renders this and not the app around it.
 */
export default function ViewportSubscription({ wholeMap }: { wholeMap?: boolean }) {
  useSubscribeFilter(
    useSyncExternalStore(subscribe, () => viewport),
    wholeMap
  );
  return null;
}
