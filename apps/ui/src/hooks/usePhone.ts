import { useSyncExternalStore } from "react";

/**
 * Below this window width the console no longer fits beside the map. It becomes a
 * sheet, the layer keys fold into one, and controls are drawn at the size of a
 * finger. The `phone` variant in `index.css` uses the same number.
 */
export const PHONE_BELOW = 640;

function subscribe(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

/** For what CSS cannot say: the row height of a virtual list, a second label. */
export function usePhone(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth < PHONE_BELOW,
    () => false
  );
}
