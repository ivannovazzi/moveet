import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExpandIcon, ShrinkIcon } from "@/components/Icons";
import { subscribeMapTarget, useReportInset } from "@/components/Map/mapInsets";
import { claimConsoleFocus } from "@/lib/focusReturn";
import { cn } from "@/lib/utils";
import { PanelHeaderKey, PanelHeaderRow } from "@/Dock/DockPanelKit";
import { CONSOLE_VIEW_ID } from "@/Dock/SectionTabs";
import { formatStaleSince, useStaleSince } from "@/hooks/staleData";
import { presenceClass, usePresence } from "../usePresence";
import { CONSOLE_MIN_WIDTH, SHEET_TOP_CSS, useConsoleSize } from "./useConsoleSize";

/**
 * The console: everything that is read or configured rather than pointed at.
 *
 * The four section panels used to float above the dock's right wing, anchored
 * to the key that opened them, and the inspector floated at the map's right
 * edge. Two independently-placed surfaces over the same corner, each clamped
 * away from the other by hand — and below roughly 1400px the clamp collapsed
 * and the panel landed underneath the inspector.
 *
 * A console cannot have that bug. It takes real layout space in the shell's
 * flex row instead of overlaying the map: the map is narrower while it is open,
 * and there is no longer a second surface over the same pixels to clamp against.
 * That is also what retires most of `mapInsets` — a camera aiming at the centre
 * of the deck.gl canvas is already aiming at the centre of the visible map,
 * because the canvas *is* the visible map.
 *
 * It is one occupant at a time, like the dev tools it is modelled on: the tab
 * bar switches what is in it, and the dock's section keys are a second way to
 * reach the same tabs. Closed, it renders nothing at all — a zero-width
 * container would still be a flex child with a border on it.
 */
export interface ConsoleProps {
  open: boolean;
  /** The open section's name, shown as the console's title. */
  title: string;
  icon?: React.ReactNode;
  /** The tab strip for the open section. */
  tabs?: React.ReactNode;
  /** Id of the selected tab, which then labels the body as its tab panel. */
  tabId?: string;
  /** Header slot before the close button — a health chip, a count. */
  headerRight?: React.ReactNode;
  /**
   * Re-mounts the body's entrance when it changes. The console stays put while
   * the operator steps between sections, so the contents are what should read
   * as having changed.
   */
  bodyKey?: string;
  onClose: () => void;
  children: React.ReactNode;
}

/** How far a finger goes before it counts as a swipe and not as a press. */
const SWIPE_PX = 30;

/** Up on the sheet's header makes it tall, down makes it low again. */
function useSwipe(setTall: (tall: boolean) => void) {
  const from = useRef<number | null>(null);
  return {
    onPointerDown: (event: React.PointerEvent) => {
      from.current = event.clientY;
    },
    onPointerUp: (event: React.PointerEvent) => {
      const moved = from.current === null ? 0 : event.clientY - from.current;
      from.current = null;
      if (Math.abs(moved) >= SWIPE_PX) setTall(moved < 0);
    },
    onPointerCancel: () => {
      from.current = null;
    },
  };
}

export default function Console({
  open,
  title,
  icon,
  tabs,
  tabId,
  headerRight,
  bodyKey,
  onClose,
  children,
}: ConsoleProps) {
  const { width, maxWidth, sheet, sheetCover, dragging, startDrag, resizeByKey, resetWidth } =
    useConsoleSize();
  // Held on screen while it fades, like every other shell surface (see
  // `usePresence`). It keeps its width for those 150ms rather than animating it
  // away: a width transition would resize the deck.gl drawing buffer on every
  // frame of the close, which is the one thing an 8000-vehicle map cannot
  // afford to do for free.
  const state = usePresence(open);
  const staleSince = useStaleSince();
  // Docked, it takes space beside the canvas and covers nothing. As a sheet it
  // covers the map's lower part, and a camera aiming at a vehicle has to know.
  // It is told of the low sheet even while the sheet is tall, because the sheet
  // comes down for whatever the camera goes to.
  const sheetUp = sheet && state !== "closed";
  useReportInset("console-sheet", sheetUp ? { bottom: sheetCover } : null);

  const [tall, setTall] = useState(false);
  useEffect(() => {
    if (!sheetUp) {
      setTall(false);
      return;
    }
    return subscribeMapTarget(() => setTall(false));
  }, [sheetUp]);
  const swipe = useSwipe(setTall);

  // Drawn a moment after it was asked to open, so whoever wants the focus in
  // here leaves word (see `requestConsoleFocus`).
  useLayoutEffect(claimConsoleFocus);

  if (state === "closed") return null;

  return (
    <aside
      data-console=""
      data-layout={sheet ? "sheet" : "docked"}
      data-tall={sheet && tall ? "" : undefined}
      // The section keys own `aria-controls` against this id.
      id="console-panel"
      // Named for what it is showing, not for the furniture: "Monitor" is what
      // the operator asked for and what a screen reader should announce on
      // entering it. `region` rather than `aside`'s implicit `complementary` —
      // this is the working surface, not an aside to one.
      role="region"
      aria-label={title}
      data-state={state}
      style={{ width, "--sheet-top": SHEET_TOP_CSS } as React.CSSProperties}
      className={cn(
        "relative my-3 mr-3 flex shrink-0 flex-col rounded-surface border border-border bg-card sheen shadow-elevated console-sheet",
        presenceClass(state, "right"),
        "phone:transition-[opacity,translate,top]"
      )}
    >
      {/* A window splitter: a separator that is focusable and has a value, so
          the arrow keys resize it as the pointer does. */}
      {!sheet && (
        <div
          role="separator"
          tabIndex={0}
          aria-label="Resize console"
          aria-orientation="vertical"
          aria-controls="console-panel"
          aria-valuenow={width}
          aria-valuemin={CONSOLE_MIN_WIDTH}
          aria-valuemax={maxWidth}
          aria-valuetext={`${width} pixels wide`}
          onKeyDown={resizeByKey}
          onPointerDown={startDrag}
          onDoubleClick={resetWidth}
          // The handle is 8px of grab area hanging over the map, with a 1px line
          // drawn inside it: a border you can actually hit without a border that
          // looks 8px thick.
          className={cn(
            "absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none",
            "before:absolute before:inset-y-0 before:left-1 before:w-0.5 before:bg-transparent",
            "before:transition-colors before:duration-fast before:ease-standard",
            "hover:before:bg-accent focus-visible:outline-none focus-visible:before:bg-accent",
            dragging && "before:bg-accent"
          )}
        />
      )}

      <div className="shrink-0 phone:touch-pan-x" {...(sheet ? swipe : undefined)}>
        {sheet && (
          <div
            aria-hidden
            className="absolute left-1/2 top-1.5 h-1 w-9 -translate-x-1/2 rounded-full bg-foreground/20"
          />
        )}
        <PanelHeaderRow
          icon={icon}
          title={title}
          right={
            <>
              {headerRight}
              {sheet && (
                <PanelHeaderKey
                  label={tall ? "Show more of the map" : "Expand panel"}
                  onClick={() => setTall(!tall)}
                >
                  {tall ? <ShrinkIcon className="size-4" /> : <ExpandIcon className="size-4" />}
                </PanelHeaderKey>
              )}
            </>
          }
          onClose={onClose}
          // Named for what closing it takes away, so the control reads the same
          // whether you reach it by eye or by screen reader.
          closeLabel={`Close ${title}`}
        >
          {tabs}
        </PanelHeaderRow>
      </div>

      {/* Grey rather than faded: the numbers stay readable, and they are worth
          reading, but nothing in them looks live any more. */}
      {staleSince !== null && (
        <p className="shrink-0 border-b border-border-soft bg-status-warn/10 px-4 py-1.5 text-meta text-status-warn">
          Not live. Last update {formatStaleSince(staleSince)}
        </p>
      )}

      <div
        key={bodyKey}
        id={CONSOLE_VIEW_ID}
        role={tabId ? "tabpanel" : undefined}
        aria-labelledby={tabId}
        data-console-body=""
        // `overflow-hidden`, like the panel surface these views used to live
        // on: each one owns its own scrolling (the vehicle list virtualizes,
        // the inspector pins an identity block above a scroller), and an outer
        // scroller would give several of them a second scrollbar.
        className={cn(
          "flex min-h-0 flex-1 animate-fade-in-fast flex-col overflow-hidden sm:rounded-b-surface",
          staleSince !== null && "grayscale"
        )}
      >
        {children}
      </div>
    </aside>
  );
}
