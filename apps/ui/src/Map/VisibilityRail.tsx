import { Fragment, useEffect, useId, useState } from "react";
import { ZoomOut } from "@/components/Icons";
import { Range } from "@/components/Inputs";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import { TRAIL_LENGTH_RANGE, useTrailLength } from "@/hooks/useTrailLength";
import { DENSITY_MIN_VEHICLES } from "./Vehicle/densityView";
import type { Modifiers, VehicleType } from "@/types";
import VehicleTypeKey from "./VehicleTypeKey";
import { useBuildingsStatus } from "./Buildings/buildingsStatus";
import { useSignalsStatus, type SignalsStatus } from "./Signals/signalsStore";
import { useDensityTooClose } from "./Vehicle/densityGate";
import { isLayerOn, VISIBILITY_LAYERS } from "./visibilityLayers";

/**
 * A corner badge on a key — the trail length, Density's threshold. Same shape
 * as the type key's hidden count (`VehicleTypeKey`): absolutely positioned, so
 * a key growing something to say never moves the keys below it.
 */
const BADGE_CLASS = cn(
  "absolute -right-0.5 -top-0.5 flex h-[14px] min-w-[14px] items-center justify-center",
  "rounded-full border-[1.5px] border-glass-bot px-[3px]",
  "font-mono text-micro font-bold leading-none tabular-nums"
);

/**
 * Why a key has nothing to show, in words beside it while it is hovered or
 * focused. On the map and not in a native tooltip, which takes a second to
 * come, never comes for the keyboard, and was the only place the reason stood.
 */
const NOTE_CLASS = cn(
  "pointer-events-none invisible absolute left-full top-1/2 z-10 ml-2 w-max max-w-[200px] -translate-y-1/2",
  "rounded-md border border-border surface-glass glass-frost px-2.5 py-1.5 text-meta text-foreground shadow-elevated",
  "group-hover/key:visible group-has-[:focus-visible]/key:visible"
);

const SIGNALS_NOTES: Partial<Record<SignalsStatus, string>> = {
  none: "No traffic signals on this map",
  simple: "Signals need the realistic traffic model",
};

/** Layers that only draw close in say so. */
const ZOOM_RANGES: Partial<Record<keyof Modifiers, string>> = {
  showBuildings: " (zoom 14+)",
  showSignals: " (zoom 15.5+)",
};

/**
 * The Density key steps through Auto, On and Off. When Auto has already put the
 * density view up, the first press is for getting rid of it, so On is skipped.
 */
function nextDensityMode(mode: boolean | undefined, autoOn: boolean): boolean | undefined {
  if (mode === undefined) return !autoOn;
  return mode ? false : undefined;
}

function densityTitle(mode: boolean | undefined, autoOn: boolean): string {
  if (mode !== undefined) {
    return mode ? "Density on (press for off)" : "Density off (press for automatic)";
  }
  return autoOn ? "Density on by itself (press for off)" : "Density automatic (press for on)";
}

export interface VisibilityRailProps {
  modifiers: Modifiers;
  onChangeModifiers: <T extends keyof Modifiers>(name: T) => (value: Modifiers[T]) => void;
  /** Vehicle-type filters, spread from the rail's funnel key. */
  hiddenVehicleTypes: Set<VehicleType>;
  onToggleVehicleType: (type: VehicleType) => void;
  /**
   * Live fleet size. Density only engages above `DENSITY_MIN_VEHICLES`, so the
   * rail needs the count to say why a lit Density key is drawing nothing.
   *
   * The other half of `shouldAggregate` is zoom, which lives in the map; the rail
   * hears about that from `densityGate`, only when it flips.
   */
  vehicleCount: number;
  /** Density came on by itself for a large fleet; its key says so. */
  densityAuto?: boolean;
}

/**
 * What the map draws, as one column of lit keys on the left edge.
 *
 * Icons only. Ten labelled switches in a panel three clicks away is a lot of
 * furniture for ten booleans the operator flips while watching the map — as keys
 * they are one press each, always in the same place, and the lit/unlit column
 * reads as the current state of the map at a glance. This is why the Settings
 * dock no longer has a Visibility tab: two places to flip the same ten flags is
 * how the palette's copy of the list drifted in the first place.
 *
 * Not every filter is a boolean: the vehicle types are five, so they collapse
 * into one key that spreads them (see `VehicleTypeKey`), seated right under the
 * Vehicles layer they narrow. Trails likewise carries its length.
 *
 * Everything a key has to say beyond lit/unlit rides as a corner badge *on* the
 * key (the type key's hidden count, the trail length, Density's threshold), so
 * the rail is one 34px key per row whichever of them are on. Chips in
 * the flow moved every key below them down ~17px the moment one appeared — the
 * operator clicked Trails and the key they were aiming at next had moved.
 *
 * It stands on the floor of the shell's left region, directly above the `Zoom`
 * cluster (8px gap) and in the same 44px width, so the left edge reads as one
 * column of keys rather than several clusters near each other. In a window too
 * low for both, the cluster stands beside it. The legends have a column of their
 * own next to it (see `LegendStack`).
 */
export default function VisibilityRail({
  modifiers,
  onChangeModifiers,
  hiddenVehicleTypes,
  onToggleVehicleType,
  vehicleCount,
  densityAuto = false,
}: VisibilityRailProps) {
  const trail = useTrailLength();
  const densityHintId = useId();
  const autoHintId = useId();
  const hintsId = useId();
  const buildingsStatus = useBuildingsStatus();
  const signalsStatus = useSignalsStatus();
  const densityTooClose = useDensityTooClose();
  const [trailOpen, setTrailOpen] = useState(false);
  const trailsOn = modifiers.showBreadcrumbs;

  // Turning trails off takes its slider with it, rather than leaving a popover
  // open over a layer that is no longer drawn.
  useEffect(() => {
    if (!trailsOn) setTrailOpen(false);
  }, [trailsOn]);

  return (
    <div
      role="group"
      aria-label="Layer visibility"
      className="flex animate-fade-up flex-col gap-0.5 map-short:grid map-short:grid-cols-2 map-squat:grid-cols-4 rounded-lg border border-border surface-glass glass-frost p-1 shadow-elevated"
    >
      {VISIBILITY_LAYERS.map((layer) => {
        const { key, label, icon } = layer;
        const isTrails = key === "showBreadcrumbs";
        const isDensity = key === "showDensity";
        const densityMode = modifiers.showDensity;
        const buildingsMissing = key === "showBuildings" && buildingsStatus === "unavailable";
        const on =
          !buildingsMissing &&
          Boolean(isDensity ? (densityMode ?? densityAuto) : isLayerOn(layer, modifiers));
        // Density silently draws nothing below its vehicle threshold, which
        // read as a broken toggle. Lit-but-inert is now a visible state: the
        // key dims and carries the count it is waiting for.
        const densityStarved = isDensity && on && vehicleCount < DENSITY_MIN_VEHICLES;
        const tooClose = isDensity && on && densityTooClose;
        const note = buildingsMissing
          ? "No building data for this map"
          : tooClose
            ? "Zoom out to see density"
            : key === "showSignals" && on
              ? SIGNALS_NOTES[signalsStatus]
              : undefined;
        const automatic = isDensity && densityMode === undefined && !densityStarved;
        const hintId = densityStarved
          ? densityHintId
          : note
            ? `${hintsId}-${key}`
            : automatic
              ? autoHintId
              : undefined;
        const title = densityStarved
          ? `Density — needs ${DENSITY_MIN_VEHICLES}+ vehicles (${vehicleCount} now)`
          : note
            ? undefined
            : isDensity
              ? densityTitle(densityMode, densityAuto)
              : `${on ? "Hide" : "Show"} ${label}${ZOOM_RANGES[key] ?? ""}`;
        const press = () => {
          if (buildingsMissing) return;
          if (isDensity) onChangeModifiers(key)(nextDensityMode(densityMode, densityAuto));
          else onChangeModifiers(key)(!on);
        };
        return (
          <Fragment key={key}>
            <div className="group/key relative flex flex-col items-center">
              <Tip label={title} side="right">
                <button
                  type="button"
                  aria-pressed={on}
                  aria-label={label}
                  // Not `disabled`: the key stays focusable, so that its reason
                  // can be reached without a mouse.
                  aria-disabled={buildingsMissing || undefined}
                  // The badge or note itself is the description, so point at it
                  // rather than duplicating the sentence in an
                  // `aria-description` (still only a draft attribute, and
                  // unsupported by most screen readers).
                  aria-describedby={hintId}
                  onClick={press}
                  className={cn(
                    "relative flex size-[2.125rem] shrink-0 cursor-pointer items-center justify-center rounded-md",
                    "transition-[background-color,color] duration-fast ease-standard",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    "[&_svg]:relative [&_svg]:size-4",
                    on
                      ? "bg-accent/[0.10] text-accent"
                      : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
                    (densityStarved || note) && "opacity-55",
                    buildingsMissing && "cursor-not-allowed"
                  )}
                >
                  {on && (
                    <span
                      aria-hidden
                      className="absolute inset-1.5 rounded-full bg-accent/25 blur-[8px]"
                    />
                  )}
                  {icon}
                </button>
              </Tip>

              {/* The threshold Density is waiting for, as a corner badge — a
                  plain span, not a button: there is nothing to press, it is a
                  readout of why the layer is idle. It is also the key's
                  accessible description, so it spells the shorthand out for a
                  reader who can't see the dimmed key behind it. */}
              {densityStarved && (
                <span
                  id={densityHintId}
                  data-testid="density-threshold-chip"
                  className={cn(BADGE_CLASS, "bg-muted-foreground text-background")}
                >
                  <span aria-hidden>{`${DENSITY_MIN_VEHICLES}+`}</span>
                  <span className="sr-only">
                    {`needs ${DENSITY_MIN_VEHICLES}+ vehicles, ${vehicleCount} now`}
                  </span>
                </span>
              )}

              {automatic && (
                <span
                  id={autoHintId}
                  data-testid="density-auto-badge"
                  className={cn(
                    BADGE_CLASS,
                    "pointer-events-none",
                    on ? "bg-accent text-white" : "bg-muted-foreground text-background"
                  )}
                >
                  <span aria-hidden>A</span>
                  <span className="sr-only">
                    Automatic: comes on where vehicles pile up on screen
                  </span>
                </span>
              )}

              {note && (
                <>
                  {tooClose && (
                    <span
                      aria-hidden
                      className={cn(
                        BADGE_CLASS,
                        "pointer-events-none bg-muted-foreground px-0 text-background"
                      )}
                    >
                      <ZoomOut className="size-2.5" strokeWidth={3} />
                    </span>
                  )}
                  <span id={hintId} data-testid="rail-note" className={NOTE_CLASS}>
                    {note}
                  </span>
                </>
              )}

              {/* Trails is the one layer with a parameter. Its length rides a
                badge on the key — a readout that is also the way to change it —
                rather than a slider parked in the rail for a layer that is off
                most of the time. */}
              {isTrails && trailsOn && (
                <>
                  <Tip label={`Trail length: ${trail.value} points`} side="right">
                    <button
                      type="button"
                      aria-label="Trail length"
                      aria-expanded={trailOpen}
                      onClick={() => setTrailOpen((open) => !open)}
                      className={cn(
                        BADGE_CLASS,
                        "cursor-pointer transition-colors duration-fast ease-standard",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        trailOpen
                          ? "bg-accent-solid text-white"
                          : "bg-muted-foreground text-background hover:bg-foreground"
                      )}
                    >
                      {trail.value}
                    </button>
                  </Tip>
                  {trailOpen && (
                    <div className="absolute left-full top-0 z-10 ml-2 w-[184px] animate-fade-in-fast rounded-lg border border-border surface-glass glass-frost p-3 shadow-elevated">
                      <Range
                        label="Trail Length"
                        value={trail.value}
                        min={TRAIL_LENGTH_RANGE.min}
                        max={TRAIL_LENGTH_RANGE.max}
                        step={TRAIL_LENGTH_RANGE.step}
                        onChange={trail.set}
                      />
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Seated under the layer it narrows: the types filter which
                vehicles arrive at all, so it belongs to Vehicles, not to the
                overlays below it. */}
            {key === "showVehicles" && (
              <VehicleTypeKey
                hiddenVehicleTypes={hiddenVehicleTypes}
                onToggle={onToggleVehicleType}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}
