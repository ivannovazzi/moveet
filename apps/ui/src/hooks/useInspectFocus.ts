import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DockNavigation } from "./useDockNavigation";

/** Where the keyboard goes between the vehicle list and the Inspect view. */
export interface RowFocus {
  /** The row that is to take the focus, once it is drawn. */
  row: string | null;
  /** This row was opened with the keyboard. */
  opened: (id: string) => void;
  /** The row has the focus, or is not in the list any more. */
  taken: () => void;
}

/**
 * Inspect takes the place of the list it was opened from, and the focus went
 * with the list. Opened with the keyboard, the focus moves to the title of
 * what is inspected, and closing it gives the list and the row back. With the
 * pointer, closing it just gives the map its space back.
 */
export function useInspectFocus({ expanded, open }: DockNavigation): RowFocus {
  const [row, setRow] = useState<string | null>(null);
  const openedFrom = useRef<string | null>(null);
  const previous = useRef(expanded);

  useLayoutEffect(() => {
    const left = previous.current;
    previous.current = expanded;
    const id = openedFrom.current;
    if (id === null || left === expanded) return;
    if (expanded === "inspect") {
      document.querySelector<HTMLElement>("#console-panel [data-panel-title]")?.focus();
      return;
    }
    openedFrom.current = null;
    if (left === "inspect" && expanded === null) {
      setRow(id);
      open("fleet");
    }
  }, [expanded, open]);

  const opened = useCallback((id: string) => {
    openedFrom.current = id;
  }, []);
  const taken = useCallback(() => setRow(null), []);

  return useMemo(() => ({ row, opened, taken }), [row, opened, taken]);
}
