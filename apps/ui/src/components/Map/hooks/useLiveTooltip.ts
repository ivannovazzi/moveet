import type { PickingInfo } from "@deck.gl/core";
import { type RefObject, useCallback, useEffect, useRef } from "react";

/** How often a tooltip is looked at again while the pointer stands still. */
export const TOOLTIP_REFRESH_MS = 200;

/**
 * Keeps the tooltip true while the pointer rests.
 *
 * Deck.gl picks, and asks for the tooltip, only when the pointer moves. Here
 * the map moves instead: a vehicle drives out from under a resting pointer, or
 * a mode begins that cannot pick it, and its tooltip and hover ring stayed
 * behind with nothing under them. So while a tooltip is up, deck is told of a
 * pointer move to the place where the pointer already is, and does the rest
 * itself: the tooltip goes, passes to what is there now, or gets its new speed.
 *
 * Only while one is up: a map at rest is not picked at all, and traffic passing
 * under a forgotten mouse does not pop up names.
 */
export function useLiveTooltip<T>(
  rootRef: RefObject<HTMLElement | null>,
  getTooltip: ((info: PickingInfo) => T) | undefined
): ((info: PickingInfo) => T) | undefined {
  const isShown = useRef(false);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let place: { clientX: number; clientY: number } | null = null;
    const note = ({ clientX, clientY, buttons }: MouseEvent) => {
      place = buttons ? null : { clientX, clientY };
    };
    // Also on a press: a made-up move without a button would end a drag.
    const forget = () => {
      place = null;
    };
    const refresh = () => {
      if (!isShown.current || !place) return;
      // Straight at deck's own root, and not bubbling: nobody else hears of it.
      root
        .querySelector(".deck-events-root")
        ?.dispatchEvent(new MouseEvent("mousemove", { ...place, bubbles: false }));
    };
    root.addEventListener("mousemove", note, true);
    root.addEventListener("mouseup", note, true);
    root.addEventListener("mousedown", forget, true);
    root.addEventListener("mouseleave", forget);
    const timer = setInterval(refresh, TOOLTIP_REFRESH_MS);
    return () => {
      clearInterval(timer);
      root.removeEventListener("mousemove", note, true);
      root.removeEventListener("mouseup", note, true);
      root.removeEventListener("mousedown", forget, true);
      root.removeEventListener("mouseleave", forget);
    };
  }, [rootRef]);

  const ask = useCallback(
    (info: PickingInfo) => {
      const content = getTooltip?.(info) as T;
      isShown.current = Boolean(content);
      return content;
    },
    [getTooltip]
  );
  return getTooltip && ask;
}
