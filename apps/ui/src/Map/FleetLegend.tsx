import { useRef } from "react";
import { cn } from "@/lib/utils";
import type { Fleet } from "@/types";
import { renderInSlot, useLegendSlot, type LegendSlot } from "./LegendStack";

interface FleetLegendProps {
  fleets: Fleet[];
  hiddenFleetIds: Set<string>;
  onToggle: (fleetId: string) => void;
  legendSlot?: LegendSlot;
}

/**
 * Which fleets are drawn, as the last card in the legend column (see
 * `LegendStack` / `LEGEND_ORDER.fleets`). Unlike the other legends it is
 * operated as well as read - each row toggles its fleet - so it re-enables
 * pointer events on itself inside the click-through column.
 */
export default function FleetLegend({
  fleets,
  hiddenFleetIds,
  onToggle,
  legendSlot,
}: FleetLegendProps) {
  const slot = useLegendSlot();
  // Stagger the entrance only on the first paint. The legend re-renders as
  // fleet vehicle counts tick; replaying the fade-up each time would flicker.
  const mountedRef = useRef(false);
  const firstPaint = !mountedRef.current;
  mountedRef.current = true;

  if (fleets.length === 0) return null;

  return renderInSlot(
    legendSlot ?? slot,
    "fleets",
    <div
      data-testid="fleet-legend"
      className={cn(
        "pointer-events-auto flex max-h-[40vh] w-full flex-col gap-1 overflow-y-auto rounded-surface border border-border",
        "surface-glass glass-frost p-2.5 shadow-elevated"
      )}
    >
      <div className="flex items-center gap-1.5">
        <span className="truncate text-meta font-semibold text-foreground/90">Fleets</span>
      </div>
      {fleets.map((fleet, i) => {
        const hidden = hiddenFleetIds.has(fleet.id);
        return (
          <button
            key={fleet.id}
            type="button"
            onClick={() => onToggle(fleet.id)}
            aria-pressed={!hidden}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left transition-colors duration-fast ease-standard hover:bg-hover active:bg-press",
              "focus-ring",
              firstPaint && "animate-fade-up"
            )}
            style={firstPaint ? { animationDelay: `${Math.min(i, 6) * 30}ms` } : undefined}
            title={hidden ? `Show ${fleet.name}` : `Hide ${fleet.name}`}
          >
            <span
              aria-hidden="true"
              className="mx-px size-2.5 shrink-0 rounded-full"
              style={
                hidden
                  ? { boxShadow: `inset 0 0 0 1.5px ${fleet.color}` }
                  : { backgroundColor: fleet.color }
              }
            />
            <span
              className={cn(
                "truncate text-meta",
                hidden ? "text-muted-foreground line-through" : "text-foreground"
              )}
            >
              {fleet.name}
            </span>
            <span className="ml-auto pl-1 text-micro tabular-nums text-muted-foreground">
              {fleet.vehicleIds.length}
            </span>
          </button>
        );
      })}
    </div>
  );
}
