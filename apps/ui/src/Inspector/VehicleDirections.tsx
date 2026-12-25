import { useCallback, useEffect, useMemo, useRef } from "react";
import type { LucideIcon } from "lucide-react";
import {
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  CornerUpLeft,
  CornerUpRight,
  MapPin,
  Navigation,
  RotateCcw,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { Position } from "@/types";
import { useDirectionContext } from "@/data/useData";
import { lacksEdges } from "@/hooks/useDirections";
import {
  buildDirectionSteps,
  placeOnRoute,
  remainingDistanceKm,
  stepIndexForEdge,
  totalDistanceKm,
  type Maneuver,
} from "@/utils/directionSteps";
import {
  clearDirectionHighlight,
  sameStep,
  setHoveredStep,
  togglePinnedStep,
  useDirectionHighlight,
} from "@/hooks/directionHighlightStore";
import { Eyebrow, Hairline, mono } from "@/Dock/DockPanelKit";
import { count } from "@/lib/plural";

/**
 * Turn-by-turn directions for the selected vehicle, rendered inside the
 * Inspector. Reads the shared direction context directly (rather than calling
 * `useDirections`) so it never registers a second set of WS listeners — the
 * always-mounted map `Direction` layer owns that subscription and this panel
 * just consumes the resulting map. The heavy step derivation is memoized on the
 * route object, so live position ticks only recompute the cheap active-step
 * lookup, not the whole list.
 */
export interface VehicleDirectionsProps {
  vehicleId: string;
  /** Current vehicle position ([lat, lng]) — drives progress highlighting. */
  position?: Position;
  /** Which way it drives, for a route that comes back along the same road. */
  heading?: number;
}

const MANEUVER_ICON: Record<Maneuver, LucideIcon> = {
  depart: Navigation,
  straight: ArrowUp,
  "slight-left": ArrowUpLeft,
  left: CornerUpLeft,
  "sharp-left": CornerUpLeft,
  "slight-right": ArrowUpRight,
  right: CornerUpRight,
  "sharp-right": CornerUpRight,
  uturn: RotateCcw,
  arrive: MapPin,
};

/** Compact distance: metres under 1 km, one-decimal km above. */
function formatDistance(km: number): string {
  if (km <= 0) return "";
  if (km < 1) return `${Math.round(km * 1000)} m`;
  return `${km.toFixed(1)} km`;
}

export default function VehicleDirections({
  vehicleId,
  position,
  heading,
}: VehicleDirectionsProps) {
  const { directions } = useDirectionContext();
  const direction = directions.get(vehicleId);

  const steps = useMemo(
    () => (direction ? buildDirectionSteps(direction.route.edges) : []),
    [direction]
  );

  const place = useMemo(
    () => (direction ? placeOnRoute(direction.route.edges, position, heading) : null),
    [direction, position, heading]
  );
  const activeStep = place ? stepIndexForEdge(steps, place.edgeIndex) : -1;

  const { hovered, pinned } = useDirectionHighlight();

  // A route is joined halfway more often than at its start: open the list at the
  // step being driven, and move on with it. Not under a reader: while the pointer
  // or the focus is in the list it waits, and once it is scrolled to other steps
  // it stays there until the current one is back in view.
  const listRef = useRef<HTMLOListElement>(null);
  const shown = useRef<{ route: unknown; step: number }>({ route: null, step: -1 });
  const keepsUp = useRef(true);
  const route = direction?.route;
  const showStep = useCallback(() => {
    const list = listRef.current;
    if (!list || activeStep < 0) return;
    const opening = shown.current.route !== route;
    if (!opening && (shown.current.step === activeStep || !keepsUp.current)) return;
    if (!opening && list.matches(":hover, :has(:focus-visible)")) return;
    shown.current = { route, step: activeStep };
    keepsUp.current = true;
    const row = list.children[activeStep] as HTMLElement | undefined;
    if (!row) return;
    // Opening is not a movement; going on to the next step is.
    list.style.scrollBehavior = opening ? "auto" : "";
    list.scrollTop = row.offsetTop - list.offsetTop;
  }, [activeStep, route]);
  useEffect(showStep, [showStep]);

  const onScroll = () => {
    const list = listRef.current;
    const row = list?.children[shown.current.step] as HTMLElement | undefined;
    if (!list || !row) return;
    const top = row.offsetTop - list.offsetTop - list.scrollTop;
    keepsUp.current = top + row.offsetHeight > 0 && top < list.clientHeight;
  };

  // Clear the map highlight when the panel unmounts or the vehicle changes, so
  // a stale segment never lingers after switching / closing the inspector.
  useEffect(() => clearDirectionHighlight, [vehicleId]);

  if (!direction || steps.length === 0) {
    return (
      <div className="shrink-0">
        <Hairline />
        <div className="px-4 py-3">
          <Eyebrow>Directions</Eyebrow>
          <div className="mt-1 text-meta text-muted-foreground">
            {lacksEdges(direction) ? "Loading route…" : "No active route."}
          </div>
        </div>
      </div>
    );
  }

  const total = totalDistanceKm(direction.route);
  const remaining = place ? place.leftKm : total;

  // Progress is measured against the summed step distances (not `route.distance`)
  // so the bar and the "remaining" readout can never disagree.
  const stepTotal = remainingDistanceKm(steps, 0);
  const travelledPct =
    activeStep >= 0 && stepTotal > 0
      ? Math.min(100, Math.max(0, ((stepTotal - remaining) / stepTotal) * 100))
      : 0;

  return (
    <div className="shrink-0">
      <Hairline />
      <div className="flex shrink-0 items-baseline justify-between gap-3 px-4 pb-2 pt-3">
        <Eyebrow>Directions</Eyebrow>
        <div className={cn(mono, "flex items-center gap-1.5 text-meta text-muted-foreground")}>
          <span className="text-foreground">{formatDistance(remaining) || "0 m"}</span>
        </div>
      </div>

      {/* A div, not <progress>: the native element can't take the panel's 3px
          hairline treatment without heavy UA-stylesheet overrides. */}
      <div className="flex shrink-0 items-center gap-2.5 px-4 pb-2.5">
        <div
          role="progressbar"
          aria-label="Route progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(travelledPct)}
          className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/[0.09]"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-normal ease-standard"
            style={{ width: `${travelledPct}%` }}
          />
        </div>
        <span className={cn(mono, "shrink-0 text-meta text-muted-foreground")}>
          {activeStep >= 0
            ? `Step ${activeStep + 1} of ${steps.length}`
            : count(steps.length, "step")}
        </span>
      </div>

      <ol
        ref={listRef}
        onScroll={onScroll}
        onPointerLeave={showStep}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) showStep();
        }}
        className="max-h-[min(34vh,260px)] overflow-y-auto overscroll-contain pb-2 motion-safe:scroll-smooth"
        aria-label="Turn-by-turn directions"
      >
        {steps.map((step, i) => {
          const Icon = MANEUVER_ICON[step.maneuver];
          const isActive = i === activeStep;
          const isDone = activeStep >= 0 && i < activeStep;
          const isTerminal = step.maneuver === "arrive";
          const dist = formatDistance(step.distanceKm);
          // Only steps with a real edge span can be drawn on the map.
          const ref = { vehicleId, start: step.edgeStart, end: step.edgeEnd };
          const canHighlight = step.edgeEnd > step.edgeStart;
          const isPinned = canHighlight && sameStep(pinned, ref);
          const isHovered = canHighlight && sameStep(hovered, ref);
          return (
            <li
              key={`${step.edgeStart}-${step.maneuver}-${i}`}
              aria-current={isActive ? "step" : undefined}
            >
              <button
                type="button"
                disabled={!canHighlight}
                aria-pressed={canHighlight ? isPinned : undefined}
                onMouseEnter={canHighlight ? () => setHoveredStep(ref) : undefined}
                onMouseLeave={canHighlight ? () => setHoveredStep(null) : undefined}
                onFocus={canHighlight ? () => setHoveredStep(ref) : undefined}
                onBlur={canHighlight ? () => setHoveredStep(null) : undefined}
                onClick={canHighlight ? () => togglePinnedStep(ref) : undefined}
                className={cn(
                  "relative flex w-full items-start gap-2.5 border-t border-border-soft px-4 py-2 text-left transition-colors duration-fast",
                  "first:border-t-0 disabled:cursor-default",
                  canHighlight && "hover:bg-hover active:bg-press focus-ring-inset",
                  (isPinned || isHovered) && "bg-selected hover:bg-selected"
                )}
              >
                <span
                  className={cn(
                    "mt-px flex size-5 shrink-0 items-center justify-center rounded-full",
                    isDone && "opacity-55",
                    isActive
                      ? "bg-accent/15 text-accent-ink"
                      : isTerminal
                        ? "bg-status-ok/12 text-status-ok"
                        : "bg-muted text-muted-foreground"
                  )}
                >
                  <Icon className="size-3" strokeWidth={2.25} />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cn(
                      "block text-label leading-snug",
                      isActive || isPinned
                        ? "font-medium text-foreground"
                        : isDone
                          ? "text-muted-foreground"
                          : "text-foreground/90"
                    )}
                  >
                    {step.instruction}
                  </span>
                  {dist && (
                    <span className={cn(mono, "mt-0.5 block text-meta text-muted-foreground")}>
                      {dist}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
