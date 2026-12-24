import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { CloseIcon, Play } from "@/components/Icons";
import { presenceClass, usePresence } from "@/shell/usePresence";

export interface StartHintProps {
  /** The simulation's `running` flag (from the sim status feed). */
  running: boolean;
  /**
   * Whether the app is far enough along to act on the hint — map data loaded
   * and the simulator reachable. Keeps the hint off the loading overlay and
   * from offering a Start that would fail.
   */
  ready: boolean;
  /** Starts the simulation. Awaited so the button can show a pending state. */
  onStart: () => unknown;
  className?: string;
}

/**
 * First-run affordance: the simulator boots PAUSED, so without this the app
 * opens on a static map with no obvious next action — the play control is one
 * unlabeled icon among many in the bottom dock.
 *
 * Visibility is deliberately one-shot. It shows only while the run has never
 * started in this session; once `running` flips true it is retired for good,
 * so pausing later does NOT bring the tutorial back at someone who has clearly
 * found the transport controls. Dismissing does the same, permanently.
 *
 * Sits top-centre, under the search bar, rather than above the dock: that
 * shelf is now Tempo/section-panel/launcher-popover territory, all of which
 * would cover it there. It is a small glass pill on the same visual system as
 * the dock (surface-glass + border + elevation), and only its own box takes
 * pointer events, so the map stays fully draggable.
 */
export default function StartHint({ running, ready, onStart, className }: StartHintProps) {
  const [dismissed, setDismissed] = useState(false);
  const [hasRun, setHasRun] = useState(running);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    if (running) setHasRun(true);
  }, [running]);

  const handleStart = useCallback(async () => {
    setStarting(true);
    try {
      await onStart();
    } finally {
      setStarting(false);
    }
  }, [onStart]);

  const visible = ready && !running && !hasRun && !dismissed;
  // Dismissing it is the one interaction it has; popping out of existence on
  // the click would be a poor answer to it. Same motion as every other shell
  // surface (see `usePresence`).
  const state = usePresence(visible);
  const shown = state !== "closed";

  // The toasts come in at the same spot. While this is up they start below it.
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const hint = ref.current;
    if (!shown || !hint) return;
    const root = document.documentElement.style;
    const report = () => root.setProperty("--shell-hint", `${hint.offsetHeight + 12}px`);
    report();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(report);
    observer?.observe(hint);
    return () => {
      observer?.disconnect();
      root.removeProperty("--shell-hint");
    };
  }, [shown]);

  if (!shown) return null;

  return (
    <div
      ref={ref}
      role="status"
      aria-label="Simulation paused"
      data-state={state}
      className={cn(
        // Placed by the shell grid's middle-centre track, which already starts
        // below the search band (see `ShellGrid`).
        "relative flex max-w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border py-2 pl-3 pr-11 @max-[30rem]/shell:pr-3",
        "surface-glass glass-frost shadow-elevated",
        presenceClass(state),
        className
      )}
    >
      <div className="flex min-w-0 flex-col @max-[30rem]/shell:pr-8">
        <span className="text-xs font-medium text-foreground">Simulation is paused</span>
        <span className="text-meta text-muted-foreground">
          Start it to get the vehicles moving.
        </span>
      </div>
      <Button onClick={handleStart} disabled={starting} aria-label="Start simulation">
        <Play />
        {starting ? "Starting…" : "Start simulation"}
      </Button>
      <Tip label="Hide" side="bottom">
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss"
          className={cn(
            "absolute right-2.5 top-3 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground",
            "transition-[color,background-color] duration-fast ease-standard",
            "hover:bg-foreground/[0.035] hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            "[&_svg]:size-3.5"
          )}
        >
          <CloseIcon />
        </button>
      </Tip>
    </div>
  );
}
