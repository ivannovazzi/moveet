import type { ClockState, TimeOfDay } from "@/types";
import { cn } from "@/lib/utils";
import { Slider } from "@/components/ui/slider";
import { Eyebrow, mono } from "./DockPanelKit";
import {
  SPEED_PRESETS,
  formatMeasuredMultiplier,
  multiplierToSlider,
  sliderToMultiplier,
  speedDescription,
} from "./tempoScale";

export interface TempoPanelProps {
  /** Lifted clock state (owned once in `Dock.tsx`). */
  clock: ClockState;
  /** The speed really reached, when it falls short of the one that is set. */
  reached?: number | null;
  onSetMultiplier: (multiplier: number) => void;
}

/**
 * What to call the hour. `timeOfDay` is a traffic profile, and its "midday" is
 * every hour that is neither rush nor night, so 19:02 read "Midday".
 */
function dayPart(timeOfDay: TimeOfDay, hour: number): string {
  if (timeOfDay === "morning_rush") return "Morning rush";
  if (timeOfDay === "evening_rush") return "Evening rush";
  if (timeOfDay === "night") return "Night";
  if (hour < 7) return "Early morning";
  if (hour < 11) return "Morning";
  if (hour < 14) return "Midday";
  if (hour < 17) return "Afternoon";
  return "Evening";
}

/** Time-of-day eyebrow tint: rush hours warn, night accent, midday neutral. */
const TIME_OF_DAY_TONE: Record<TimeOfDay, string> = {
  morning_rush: "text-status-warn",
  midday: "text-muted-foreground",
  evening_rush: "text-status-warn",
  night: "text-accent",
};

/**
 * Tempo details panel: a big monospace multiplier with
 * its human phrasing on the left, a time-of-day eyebrow + big clock readout on
 * the right, a full-width log-scale scrubber, and the four speed presets.
 *
 * It carries no heading of its own: the panel's single header row ("Tempo",
 * with the way out) is drawn by `AnchoredPanel`. This used to stack three —
 * the panel eyebrow, then an eyebrow and a title inside the body.
 *
 * Clock state is lifted in `Dock.tsx` — this panel never calls `useClock`.
 */
export default function TempoPanel({ clock, reached = null, onSetMultiplier }: TempoPanelProps) {
  const sliderValue = multiplierToSlider(clock.speedMultiplier);
  const now = new Date(clock.currentTime);
  const timeStr = now.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  return (
    <div className="flex flex-col gap-[15px] p-[15px]">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <div
            className={cn(
              mono,
              "text-[34px] font-semibold leading-[0.9] tracking-[-0.02em] text-foreground"
            )}
          >
            {clock.speedMultiplier}
            <span className="text-title font-medium text-muted-foreground">×</span>
          </div>
          <div className="mt-1.5 text-meta text-muted-foreground">
            {speedDescription(clock.speedMultiplier)}
          </div>
        </div>
        <div className="text-right">
          <Eyebrow className={TIME_OF_DAY_TONE[clock.timeOfDay]}>
            {dayPart(clock.timeOfDay, now.getHours())}
          </Eyebrow>
          <div
            className={cn(mono, "mt-[3px] text-[26px] font-semibold leading-none text-foreground")}
          >
            {timeStr}
          </div>
        </div>
      </div>

      {reached !== null && (
        <p className="text-meta text-status-warn">
          Cannot keep up: running at {formatMeasuredMultiplier(reached)}×
        </p>
      )}

      <Slider
        min={0}
        max={100}
        value={[sliderValue]}
        onValueChange={([v]) => onSetMultiplier(sliderToMultiplier(v))}
        aria-label="Simulation tempo"
      />

      <div className="grid grid-cols-4 gap-1.5">
        {SPEED_PRESETS.map((preset) => {
          const active = clock.speedMultiplier === preset;
          return (
            <button
              key={preset}
              type="button"
              aria-pressed={active}
              onClick={() => onSetMultiplier(preset)}
              className={cn(
                mono,
                "rounded-[7px] border py-[7px] text-label font-semibold",
                "transition-[color,background-color,box-shadow] duration-fast ease-standard",
                active
                  ? "border-transparent surface-accent text-white shadow-glow-accent"
                  : "border-border-soft bg-foreground/[0.04] text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground"
              )}
            >
              {preset}×
            </button>
          );
        })}
      </div>
    </div>
  );
}
