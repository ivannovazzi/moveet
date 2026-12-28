import { useSyncExternalStore } from "react";
import type { MapStatusPayload } from "@/utils/wsTypes";
import { announceWorldChange } from "./worldChange";

/**
 * Which simulator map the loaded network belongs to, as a tiny module store.
 *
 * The simulator can hot-swap its road network (`POST /maps/:id/activate`) and
 * announces it on the `map` WebSocket channel. The network, roads, POIs and
 * building tiles are fetched once and cached, so the hooks that load them read
 * the revision from here and refetch when it moves.
 *
 * The first `active` frame (sent on every WebSocket connect) only records the
 * id: the initial fetches already returned that map. A later `active` frame
 * with a different id, live or after a reconnect, bumps the revision.
 *
 * A map can also get its water, parks and land use while it is open. That has a
 * revision of its own, so that only the ground is loaded again.
 */

let activeMapId: string | null = null;
let revision = 0;
/** Whether the active map had its land when the simulator last described it. */
let hasLand = false;
let landRevision = 0;
/** Whether the roads of the active map have heights, whose source has to be credited. */
let hasHeights = false;
const listeners = new Set<() => void>();

export function getMapRevision(): number {
  return revision;
}

/**
 * Feeds a `map` WebSocket frame into the store. Returns true when it switched
 * the client to a different map (the revision moved).
 */
export function handleMapStatus(payload: MapStatusPayload): boolean {
  // While switching, the frame describes the map that is not there yet.
  if (payload.status === "switching") return false;
  const id = payload.map.id;
  const hadLand = hasLand;
  if (id === activeMapId || payload.status === "active") {
    hasLand = payload.map.hasLand ?? false;
    setHasHeights(payload.map.hasHeights ?? false);
  }
  if (id === activeMapId) {
    if (hasLand && !hadLand) {
      landRevision += 1;
      for (const listener of listeners) listener();
    }
    return false;
  }
  if (payload.status !== "active") return false;
  const first = activeMapId === null;
  activeMapId = id;
  if (first) return false;
  revision += 1;
  for (const listener of listeners) listener();
  announceWorldChange("map");
  return true;
}

function setHasHeights(next: boolean): void {
  if (next === hasHeights) return;
  hasHeights = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Increments each time the simulator switches to a different map. */
export function useMapRevision(): number {
  return useSyncExternalStore(subscribe, getMapRevision, getMapRevision);
}

/** Increments each time the open map is given its water, parks and land use. */
export function useLandRevision(): number {
  return useSyncExternalStore(
    subscribe,
    () => landRevision,
    () => landRevision
  );
}

/** Whether the roads of the open map have heights. */
export function useMapHasHeights(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hasHeights,
    () => hasHeights
  );
}

/** Test hook: forget the active map and the revisions. */
export function resetMapRevision(): void {
  activeMapId = null;
  revision = 0;
  hasLand = false;
  landRevision = 0;
  hasHeights = false;
}
