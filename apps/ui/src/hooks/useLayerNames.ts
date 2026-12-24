import { useCallback, useSyncExternalStore } from "react";

const STORAGE_KEY = "layerNames";

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

let shown = readStored();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test seam: back to what is stored, or to the default. */
export function resetLayerNames(): void {
  shown = readStored();
  for (const listener of listeners) listener();
}

/**
 * Whether the layer keys carry their names. On until switched off: thirteen
 * bare icons are only quick for someone who has already learned them. The map
 * controls below the keys follow it, so that the column keeps one width.
 *
 * A map with no room for the names draws the icons alone whatever this says
 * (the `map-low` variant in `index.css`).
 */
export function useLayerNames(): [shown: boolean, toggle: () => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => shown,
    () => true
  );
  const toggle = useCallback(() => {
    shown = !shown;
    try {
      localStorage.setItem(STORAGE_KEY, shown ? "on" : "off");
    } catch {
      // Without storage it lasts for the session.
    }
    for (const listener of listeners) listener();
  }, []);
  return [value, toggle];
}
