import { useCallback, useState } from "react";

const STORAGE_KEY = "legendOpen";

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

/**
 * Whether the legends show under their heading. Open until folded: what the
 * colours mean has to be there for whoever has not asked yet, and whoever has
 * learned them gets the map back.
 */
export function useLegendOpen(): [open: boolean, toggle: () => void] {
  const [open, setOpen] = useState(readStored);
  const toggle = useCallback(() => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(STORAGE_KEY, next ? "on" : "off");
    } catch {
      // Without storage it lasts for the session.
    }
  }, [open]);
  return [open, toggle];
}
