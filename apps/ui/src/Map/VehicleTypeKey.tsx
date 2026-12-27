import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import type { VehicleType } from "@/types";
import { VEHICLE_TYPES } from "./Vehicle/vehicleTypes";
import { RAIL_KEY, RAIL_KEY_BARE, RAIL_KEY_NAMED, RailName, railKeyState } from "./railKey";
import {
  AmbulanceIcon,
  Bus,
  CarIcon,
  FilterIcon,
  MotorcycleIcon,
  SpreadIcon,
  TruckIcon,
} from "@/components/Icons";

const ICONS: Record<VehicleType, ReactNode> = {
  car: <CarIcon />,
  truck: <TruckIcon />,
  motorcycle: <MotorcycleIcon />,
  ambulance: <AmbulanceIcon />,
  bus: <Bus />,
};

export interface VehicleTypeKeyProps {
  hiddenVehicleTypes: Set<VehicleType>;
  onToggle: (type: VehicleType) => void;
  /** Its name stands beside the icon, like the layer keys around it. */
  named?: boolean;
}

/**
 * One rail key that holds five: the vehicle-type filters, spread on demand.
 *
 * Five permanent keys for types would be half the rail's height spent on a
 * filter that is left alone most of the time, so they collapse into a funnel key
 * that spreads them rightward when pressed. Press again, Escape, or a click
 * outside closes it; Tab still reaches the type keys, and focus leaving the
 * cluster closes it, so a keyboard gets the same cluster a pointer does.
 *
 * Deliberately NOT on hover: the rail is a column of keys the pointer crosses
 * on its way to any of them, so a hover trigger flashed the spread open on the
 * way past, and hover-open fighting click-toggle left the cluster stuck open
 * after a click-then-leave. One press, one state.
 *
 * A count on the key reports how many types are currently filtered out: with the
 * cluster collapsed, the fact that a filter is on at all has to survive on the
 * key itself, or vehicles go missing from the map with nothing on screen saying
 * why (the legend box used to carry that by being permanently visible).
 */
export default function VehicleTypeKey({
  hiddenVehicleTypes,
  onToggle,
  named = false,
}: VehicleTypeKeyProps) {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const hiddenCount = hiddenVehicleTypes.size;
  const filtering = hiddenCount > 0;

  // Focus opens the cluster so Tab reaches the type keys; a blur that lands
  // outside the wrapper closes it again.
  const onBlur = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  }, []);

  // Dismissal while open: a press anywhere else, or Escape. Same pattern as
  // `SearchBar` — the mousedown lands before the key's own click, so the
  // contains() guard is what keeps a press on the key a toggle rather than a
  // close-then-reopen.
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node | null)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Claim the press so the app-level Escape doesn't also clear the
      // selection underneath the cluster.
      e.preventDefault();
      setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapperRef} className="relative flex flex-col items-center" onBlur={onBlur}>
      <Tip
        label={filtering ? `Vehicle types: ${hiddenCount} hidden` : "Vehicle types: all shown"}
        side="right"
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label="Vehicle types"
          onClick={() => setOpen((wasOpen) => !wasOpen)}
          className={cn(
            RAIL_KEY,
            named ? RAIL_KEY_NAMED : RAIL_KEY_BARE,
            railKeyState(filtering || open, named)
          )}
        >
          <FilterIcon />
          {named && (
            <>
              <RailName>Vehicle types</RailName>
              <SpreadIcon className="-mr-[3px] ml-auto size-3! map-low:hidden" />
            </>
          )}
          {filtering && (
            <span
              className={cn(
                "absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center",
                "rounded-sm bg-accent-solid px-[3px]",
                "text-badge font-semibold leading-none tabular-nums text-white",
                named && "right-7 top-1.5 map-low:right-0.5 map-low:top-0.5"
              )}
            >
              {hiddenCount}
              <span className="sr-only">{hiddenCount} vehicle types hidden</span>
            </span>
          )}
        </button>
      </Tip>

      {open && (
        // `pl-2` rather than `ml-2`: the gap belongs to the flyout, so a press
        // in it counts as inside the cluster.
        <div className="absolute left-full top-0 z-10 pl-2 phone:left-auto phone:right-0 phone:top-full phone:pl-0 phone:pt-1">
          <div
            role="group"
            aria-label="Vehicle type filters"
            className="flex w-max max-w-[min(30rem,80vw)] animate-fade-in-fast flex-wrap gap-(--hairline) overflow-hidden rounded-surface border border-border bg-popover bg-[linear-gradient(var(--color-border-soft)_0_0)] shadow-floating"
          >
            {VEHICLE_TYPES.map(({ type, label, color }) => {
              const hidden = hiddenVehicleTypes.has(type);
              return (
                <Tip key={type} label={hidden ? `Show ${label}` : `Hide ${label}`}>
                  <button
                    type="button"
                    aria-pressed={!hidden}
                    aria-label={label}
                    onClick={() => onToggle(type)}
                    className={cn(
                      "flex h-8 shrink-0 grow cursor-pointer items-center gap-1.5 px-2.5 text-meta",
                      "transition-colors duration-fast ease-standard",
                      "focus-ring-inset",
                      "[&_svg]:size-4",
                      hidden
                        ? "bg-popover text-muted-foreground line-through hover:bg-muted hover:text-foreground"
                        : "bg-popover text-foreground hover:bg-muted"
                    )}
                  >
                    <span aria-hidden="true" style={hidden ? undefined : { color }}>
                      {ICONS[type]}
                    </span>
                    {label}
                  </button>
                </Tip>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
