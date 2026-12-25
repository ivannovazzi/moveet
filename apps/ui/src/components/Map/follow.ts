import { useSyncExternalStore } from "react";

/**
 * The vehicle the camera stays with.
 *
 * A module store like `mapInsets`: the key that turns it on stands in the shell,
 * a hand on the map turns it off, and the camera reads it. Every way of moving
 * the map elsewhere ends it (see `useDeckViewState`).
 */
let followed: string | null = null;
const listeners = new Set<() => void>();

function set(id: string | null): void {
  if (id === followed) return;
  followed = id;
  for (const listener of listeners) listener();
}

export const startFollowing = (vehicleId: string): void => set(vehicleId);
export const stopFollowing = (): void => set(null);
export const getFollowing = (): string | null => followed;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The id of the vehicle being followed, or null. */
export function useFollowing(): string | null {
  return useSyncExternalStore(subscribe, getFollowing);
}
