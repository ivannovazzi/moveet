import type { DockNavigation } from "./useDockNavigation";
import { useFallingEdge } from "./useFallingEdge";

/**
 * Closes the console's Inspect view when the selection it was showing goes
 * away. Kept open it is a 420 px empty column, and it takes a second Escape to
 * get that part of the map back. Any other section stays: it does not depend on
 * the selection.
 */
export function useEmptyInspectorClose(hasSelection: boolean, navigation: DockNavigation): void {
  useFallingEdge(hasSelection, () => {
    if (navigation.expanded === "inspect") navigation.close();
  });
}
