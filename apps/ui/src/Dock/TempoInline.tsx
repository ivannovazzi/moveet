import { useRef } from "react";
import { Tip } from "@/components/ui/tip";
import { cn } from "@/lib/utils";
import type { ClockState } from "@/types";
import { formatTimeOfDay } from "@/lib/simulatedTime";
import { formatMeasuredMultiplier, multiplierToSlider } from "./tempoScale";

export interface TempoInlineProps {
  /** Lifted clock state (owned once in `Dock.tsx` — never call `useClock` twice). */
  clock: ClockState;
  /** The speed really reached, when it falls short of the one that is set. */
  reached?: number | null;
  /** Whether the Tempo panel is open (drives the button's lit state). */
  detailsOpen: boolean;
  onToggleDetails: () => void;
  /** Ref forwarded to the button — the Tempo panel anchors to it. */
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
  /**
   * Tempo drives the live simulation clock, which a replay isn't running on, so
   * the readout goes quiet rather than implying it steers the playback (replay
   * speed lives in the centre slot's replay rail).
   */
  disabled?: boolean;
}

/**
 * The tempo key: the time of day in the simulated world and the current
 * multiplier, as a readout that opens the Tempo panel to change it.
 *
 * The inline scrubber that used to live here is gone. It read as a progress bar
 * for a simulation that has no end, it was the only draggable track on a bar of
 * discrete keys, and it made the dock's left half look like a media player. The
 * scale and the presets are in the panel, one click away, where there is room for
 * them.
 */
export default function TempoInline({
  clock,
  reached = null,
  detailsOpen,
  onToggleDetails,
  buttonRef,
  disabled = false,
}: TempoInlineProps) {
  const localRef = useRef<HTMLButtonElement>(null);
  const ref = buttonRef ?? localRef;
  const isRealTime = clock.speedMultiplier === 1;
  // How far up the log scale we are, as a 4-segment gauge beside the number.
  const lit = Math.round((multiplierToSlider(clock.speedMultiplier) / 100) * 4);

  const measured = reached === null ? null : `${formatMeasuredMultiplier(reached)}×`;
  const label = measured
    ? `Running at ${measured}: the simulator cannot keep up with ${clock.speedMultiplier}×`
    : "Tempo and time of day";

  return (
    <Tip
      label={disabled ? "Tempo applies to the live simulation, not a replay" : label}
      keys={disabled ? undefined : "[ ]"}
    >
      <button
        ref={ref}
        type="button"
        onClick={onToggleDetails}
        disabled={disabled}
        aria-expanded={detailsOpen}
        aria-controls="dock-tempo-panel"
        aria-label={`Tempo ${clock.speedMultiplier}×${measured ? `, running at ${measured}` : ""}`}
        className={cn(
          "segmented group relative h-10 shrink-0 justify-center phone:grow text-meta tabular-nums",
          "cell transition-colors duration-fast ease-standard",
          "disabled:pointer-events-none disabled:opacity-40",
          detailsOpen ? "cell-on text-foreground" : "text-muted-foreground hover:text-foreground"
        )}
      >
        {/* The time in the simulated world: what every arrival and every alert on
            screen is read against. */}
        <span className="flex items-center px-3 text-title font-semibold tracking-[-0.01em] text-foreground">
          {formatTimeOfDay(Date.parse(clock.currentTime))}
        </span>
        <span className="flex items-center gap-2 px-3">
          <span
            className={cn(
              "text-label font-semibold",
              measured ? "text-status-warn" : isRealTime ? "text-foreground" : "text-accent"
            )}
          >
            {measured ?? `${clock.speedMultiplier}×`}
          </span>
          {measured && (
            <span className="whitespace-nowrap text-micro text-muted-foreground max-sm:hidden">
              of {clock.speedMultiplier}×
            </span>
          )}
          {/* four-segment gauge: how far up the tempo scale the run is */}
          <span aria-hidden className="flex items-end gap-0.5">
            {[0, 1, 2, 3].map((i) => (
              <span
                key={i}
                className={cn(
                  "w-[3px] rounded-full transition-colors duration-fast ease-standard",
                  i === 0 && "h-1",
                  i === 1 && "h-1.5",
                  i === 2 && "h-2",
                  i === 3 && "h-2.5",
                  i < lit ? "bg-accent" : "bg-foreground/30"
                )}
              />
            ))}
          </span>
        </span>
      </button>
    </Tip>
  );
}
