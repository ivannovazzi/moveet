import { useCallback, useRef } from "react";
import { useFallingEdge } from "@/hooks/useFallingEdge";

/**
 * The control the pointer pressed last, for as long as it has the focus. A
 * click leaves the focus behind on a button the operator is done with, so Space
 * runs the simulation there; on a button reached with Tab it presses the
 * button. Kept up to date by `useInteractionKeyboard`.
 */
export const clickedControl: { current: Element | null } = { current: null };

let returning = false;

/** True while `giveFocus` runs: the control should not open anything of its own. */
export const isFocusReturning = () => returning;

/** Moves the focus. `asClicked` leaves Space with the simulation, as after a click. */
export function giveFocus(target: HTMLElement | null, asClicked = false): void {
  if (!target) return;
  if (asClicked) clickedControl.current = target;
  returning = true;
  try {
    target.focus();
  } finally {
    returning = false;
  }
}

interface FocusOrigin {
  element: HTMLElement | null;
  clicked: boolean;
}

/**
 * Gives the focus back to whatever opened something, once that is closed and
 * the focus was lost with it. Call the returned function when it is opened.
 *
 * The opener is often redrawn meanwhile, so it is found again by its id, and
 * `fallbackId` stands in for one that is gone or for a bare shortcut. Focus
 * that has since moved to another control stays there, unless `leaving` says
 * that control is about to go: a surface that fades out still has the focus.
 */
export function useFocusReturn(
  open: boolean,
  { fallbackId, leaving }: { fallbackId?: string; leaving?: (active: Element) => boolean } = {}
): () => void {
  const origin = useRef<FocusOrigin | null>(null);

  useFallingEdge(open, () => {
    const from = origin.current;
    origin.current = null;
    if (!from) return;
    const active = document.activeElement;
    // Clicking the map to use a tool focuses the map, not a control.
    const onMap = !from.clicked && active?.matches('[aria-label="Map"]');
    if (active && active !== document.body && !onMap && !leaving?.(active)) return;
    const id = from.element?.id;
    const opener = from.element?.isConnected
      ? from.element
      : id
        ? document.getElementById(id)
        : null;
    if (opener) giveFocus(opener, from.clicked);
    else if (fallbackId) {
      giveFocus(document.getElementById(fallbackId), from.clicked || from.element === null);
    }
  });

  return useCallback(() => {
    const active = document.activeElement;
    const element = active instanceof HTMLElement && active !== document.body ? active : null;
    origin.current = {
      element,
      clicked: element !== null && clickedControl.current === element,
    };
  }, []);
}

// ─── Into the console ───────────────────────────────────────────────

export const CONSOLE_TITLE = "[data-panel-title]";
export const CONSOLE_TAB = '[role="tab"][aria-selected="true"]';

/** Longer than the console takes to appear, too short to surprise anyone later. */
const REQUEST_MS = 300;
let wanted: string | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;

/** Asks for the focus to go to a part of the console, as soon as it is drawn. */
export function requestConsoleFocus(part: string): void {
  wanted = part;
  clearTimeout(expiry);
  expiry = setTimeout(() => {
    wanted = null;
  }, REQUEST_MS);
}

/** Answers a request, if there is one and its target is on screen. */
export function claimConsoleFocus(): void {
  if (wanted === null) return;
  const target = document.querySelector<HTMLElement>(`#console-panel ${wanted}`);
  if (!target) return;
  wanted = null;
  target.focus();
}
