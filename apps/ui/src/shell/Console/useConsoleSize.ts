import { useCallback, useEffect, useRef, useState } from "react";
import { PHONE_BELOW } from "@/hooks/usePhone";

/**
 * How wide the console is, and the drag that changes it.
 *
 * The console takes real layout space rather than floating over the map, so its
 * width is the operator's to set the way a browser's dev tools are: drag the
 * edge, and it is still that wide tomorrow. That is the whole reason the width
 * is state here instead of a constant — a floating panel's width is a design
 * decision, a docked one's is a preference.
 */

/** Narrower than this and the vehicle list's rows start wrapping. */
export const CONSOLE_MIN_WIDTH = 320;

/** Wide enough for the analytics charts, and for Monitor's six views on one line. */
export const CONSOLE_DEFAULT_WIDTH = 440;

/**
 * The console may take a little over half the window and no more. Past that the
 * map stops being the thing you are working on, and deck.gl is left rendering a
 * sliver — the same reasoning as `MIN_VISIBLE` in `mapInsets`.
 */
export const CONSOLE_MAX_FRACTION = 0.55;

/** The least the map keeps beside the console: room for the search bar and the dock. */
export const MAP_MIN_WIDTH = 360;

/**
 * Below this window width the two no longer fit side by side at all, and the
 * console is a sheet over the map (the `console-sheet` utility in `index.css`
 * uses the same number).
 */
export const SHEET_BELOW = PHONE_BELOW;

/** Where the low sheet starts, as a share of the window from the top. */
const SHEET_TOP = 0.45;

/**
 * How far from the bottom it reaches at the least: over the dock, its own header
 * and a list's search and column heads, with a few rows of the list to show for
 * it. On a small phone the share alone ended before the first row.
 */
const SHEET_MIN_COVER = 460;

/** The same for the stylesheet (`console-sheet` in `index.css`). */
export const SHEET_TOP_CSS = `min(${SHEET_TOP * 100}%, 100% - ${SHEET_MIN_COVER}px)`;

/** How much of a window the low sheet covers, from the bottom up. */
export function lowSheetCover(viewportHeight: number): number {
  return Math.min(
    viewportHeight,
    Math.max(Math.round(viewportHeight * (1 - SHEET_TOP)), SHEET_MIN_COVER)
  );
}

/** One press of an arrow key on the handle, and one with Shift. */
const KEY_STEP = 16;
const KEY_STEP_LARGE = 64;

const WIDTH_KEY = "moveet.console.width";

/** Every storage read is a `try` — Safari's private mode throws on access. */
function readStoredWidth(): number {
  try {
    const raw = window.localStorage.getItem(WIDTH_KEY);
    if (!raw) return CONSOLE_DEFAULT_WIDTH;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : CONSOLE_DEFAULT_WIDTH;
  } catch {
    return CONSOLE_DEFAULT_WIDTH;
  }
}

function writeStoredWidth(width: number): void {
  try {
    window.localStorage.setItem(WIDTH_KEY, String(width));
  } catch {
    // A preference that cannot be saved is not worth failing a drag over.
  }
}

/** The widest the console may be right now, given the window it is in. */
export function maxConsoleWidth(viewportWidth: number): number {
  return Math.max(
    CONSOLE_MIN_WIDTH,
    Math.min(Math.round(viewportWidth * CONSOLE_MAX_FRACTION), viewportWidth - MAP_MIN_WIDTH)
  );
}

export function clampConsoleWidth(width: number, viewportWidth: number): number {
  return Math.min(Math.max(Math.round(width), CONSOLE_MIN_WIDTH), maxConsoleWidth(viewportWidth));
}

export interface ConsoleSize {
  width: number;
  /** The widest it may be in this window. */
  maxWidth: number;
  /** The window is too narrow for a console beside the map (see `SHEET_BELOW`). */
  sheet: boolean;
  /** How much of the window the low sheet covers, from the bottom up. */
  sheetCover: number;
  /** True while the edge is being dragged — the map suppresses its own cursor. */
  dragging: boolean;
  /** `onPointerDown` for the drag handle. */
  startDrag: (event: React.PointerEvent<HTMLElement>) => void;
  /** `onKeyDown` for the drag handle: arrows, Home and End. */
  resizeByKey: (event: React.KeyboardEvent<HTMLElement>) => void;
  /** Double-click the handle: back to the default width. */
  resetWidth: () => void;
}

export function useConsoleSize(): ConsoleSize {
  // What the operator asked for, and what the window allows of it. Kept apart so
  // a window that is narrow for a minute does not overwrite the preference.
  const [preferred, setPreferred] = useState<number>(readStoredWidth);
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const [viewportHeight, setViewportHeight] = useState(() => window.innerHeight);
  const width = clampConsoleWidth(preferred, viewport);
  const [dragging, setDragging] = useState(false);

  // The pending width of the frame in flight. A pointermove can fire several
  // times per frame, and every commit resizes the deck.gl canvas and its GL
  // viewport — so moves coalesce into one `setWidth` per frame instead.
  const pendingRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);

  const commit = useCallback(() => {
    frameRef.current = null;
    const next = pendingRef.current;
    pendingRef.current = null;
    if (next !== null) setPreferred(next);
  }, []);

  const startDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture?.(event.pointerId);
      setDragging(true);

      // The console is flush with the window's right edge, so its width is
      // simply how far the pointer is from that edge. No offset to carry, and
      // no drift if the pointer leaves the handle mid-drag.
      const onMove = (move: PointerEvent) => {
        pendingRef.current = clampConsoleWidth(window.innerWidth - move.clientX, window.innerWidth);
        if (frameRef.current === null) {
          frameRef.current = requestAnimationFrame(commit);
        }
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (frameRef.current !== null) {
          cancelAnimationFrame(frameRef.current);
          commit();
        }
        setDragging(false);
        handle.releasePointerCapture?.(event.pointerId);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [commit]
  );

  // Persist on settle, not per frame: a drag across the window would otherwise
  // be a few hundred synchronous storage writes.
  useEffect(() => {
    if (dragging) return;
    writeStoredWidth(preferred);
  }, [dragging, preferred]);

  // A window narrowed past the console's share takes the width down with it.
  // Without this the console keeps a width the window no longer has and the map
  // is squeezed to nothing.
  useEffect(() => {
    const onResize = () => {
      setViewport(window.innerWidth);
      setViewportHeight(window.innerHeight);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const resizeByKey = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
      const target = {
        // The handle is the console's left edge, so left is wider.
        ArrowLeft: width + step,
        ArrowRight: width - step,
        Home: CONSOLE_MIN_WIDTH,
        End: maxConsoleWidth(viewport),
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      setPreferred(clampConsoleWidth(target, viewport));
    },
    [width, viewport]
  );

  const resetWidth = useCallback(() => setPreferred(CONSOLE_DEFAULT_WIDTH), []);

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    },
    []
  );

  return {
    width,
    maxWidth: maxConsoleWidth(viewport),
    sheet: viewport < SHEET_BELOW,
    sheetCover: lowSheetCover(viewportHeight),
    dragging,
    startDrag,
    resizeByKey,
    resetWidth,
  };
}
