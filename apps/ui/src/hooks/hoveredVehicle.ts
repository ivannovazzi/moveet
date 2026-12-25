import { useSyncExternalStore } from "react";

/**
 * The vehicle under the pointer, on the map or in a list.
 *
 * A store of its own rather than App state: it changes with every few pixels of
 * pointer movement, and two map layers are all that shows it.
 */
let hovered: string | undefined;
const listeners = new Set<() => void>();

export function setHoveredVehicle(id: string | undefined): void {
  if (id === hovered) return;
  hovered = id;
  for (const listener of listeners) listener();
}

export const clearHoveredVehicle = (): void => setHoveredVehicle(undefined);

export const getHoveredVehicle = (): string | undefined => hovered;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useHoveredVehicle(): string | undefined {
  return useSyncExternalStore(subscribe, getHoveredVehicle);
}
