import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { simulatedNow } from "@/lib/simulatedTime";
import { NativeSelect, SquaredButton } from "@/components/Inputs";
import { Button } from "@/components/ui/button";
import { CloseIcon } from "@/components/Icons";
import { Eyebrow, ROW, Tag, mono } from "@/Dock/DockPanelKit";
import {
  conditionEffects,
  conditionPhase,
  conditionTiming,
  isSoleVehicleCondition,
} from "@/lib/conditions";
import type { ConditionDTO } from "@moveet/shared-types";

/** How long "Park here" holds, offered as a short list. */
export const PARK_DURATIONS: { label: string; ms?: number }[] = [
  { label: "until resumed" },
  { label: "5 min", ms: 5 * 60_000 },
  { label: "15 min", ms: 15 * 60_000 },
  { label: "1 hour", ms: 60 * 60_000 },
];

export interface VehicleConditionsProps {
  vehicleId: string;
  /** Live conditions that select this vehicle (resolved by App). */
  conditions: ConditionDTO[];
  /** An active park condition holds the vehicle. */
  parked: boolean;
  /** The vehicle is on a live job: the simulator refuses to relocate it (409). */
  onJob: boolean;
  /** The map is waiting for this vehicle's relocation point. */
  relocating: boolean;
  /** Why the last relocation was refused, verbatim from the simulator. */
  relocateError: string | null;
  onPark: (durationMs?: number) => void;
  /** Ends the park conditions that hold only this vehicle. */
  onResume: () => void;
  onRemove: (conditionId: string) => void;
  onRelocate: () => void;
  onCancelRelocate: () => void;
  onDismissError: () => void;
}

/**
 * The vehicle card's conditions: what is in force on this unit, and the two
 * things an operator does to one unit directly, park it or move it.
 *
 * Only a condition that targets this vehicle alone can be ended from here.
 * One that also holds a fleet or a vehicle type is marked "shared" and is
 * ended from Monitor › Conditions, so a click on one card cannot quietly
 * resume forty other vehicles.
 */
export default function VehicleConditions({
  vehicleId,
  conditions,
  parked,
  onJob,
  relocating,
  relocateError,
  onPark,
  onResume,
  onRemove,
  onRelocate,
  onCancelRelocate,
  onDismissError,
}: VehicleConditionsProps) {
  const [parkFor, setParkFor] = useState(0);
  const [now, setNow] = useState(() => simulatedNow());

  useEffect(() => {
    if (conditions.length === 0) return;
    setNow(simulatedNow());
    const interval = setInterval(() => setNow(simulatedNow()), 1000);
    return () => clearInterval(interval);
  }, [conditions.length]);

  const resumable = conditions.some((c) => c.park && isSoleVehicleCondition(c, vehicleId));

  return (
    <section aria-label="Vehicle conditions" className="shrink-0 border-t border-border-soft py-3">
      <div className="flex items-center justify-between gap-2 px-4 pb-2">
        <Eyebrow>Conditions</Eyebrow>
        {parked && <Tag tone="warn">Parked</Tag>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 px-4">
        {parked ? (
          <Button
            variant="outline"
            size="xs"
            onClick={onResume}
            disabled={!resumable}
            title={
              resumable
                ? "End the park conditions holding only this vehicle"
                : "Parked by a shared condition: end it in Monitor › Conditions"
            }
          >
            Resume
          </Button>
        ) : (
          <span className="flex items-center gap-1">
            <Button
              variant="outline"
              size="xs"
              onClick={() => onPark(PARK_DURATIONS[parkFor]?.ms)}
              title="Hold this vehicle where it is: speed 0, its route kept"
            >
              Park here
            </Button>
            <NativeSelect
              value={parkFor}
              aria-label="Park duration"
              onChange={(e) => setParkFor(Number(e.target.value))}
            >
              {PARK_DURATIONS.map((d, i) => (
                <option key={d.label} value={i}>
                  {d.label}
                </option>
              ))}
            </NativeSelect>
          </span>
        )}
        {relocating ? (
          <Button variant="outline" size="xs" onClick={onCancelRelocate}>
            Cancel relocate
          </Button>
        ) : (
          <Button
            variant="outline"
            size="xs"
            onClick={onRelocate}
            disabled={onJob}
            title={
              onJob
                ? "On a job: cancel the job before relocating"
                : "Pick a point on the map to move this vehicle to"
            }
          >
            Relocate
          </Button>
        )}
      </div>

      {relocating && (
        <p
          role="status"
          className="mx-4 mt-2 rounded-md bg-selected px-3 py-2 text-meta text-foreground"
        >
          Click the map where this vehicle should be. Esc cancels.
        </p>
      )}

      {relocateError && (
        <div
          role="alert"
          className="mx-4 mt-2 flex items-start justify-between gap-2 rounded-md bg-status-error/10 px-3 py-2 text-meta text-foreground"
        >
          <span>
            <span className="font-medium text-status-error">Relocate refused.</span> {relocateError}
          </span>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={onDismissError}
            className="-mr-1 rounded-[4px] p-0.5 text-muted-foreground hover:bg-press hover:text-foreground focus-ring"
          >
            <CloseIcon className="size-3.5" />
          </button>
        </div>
      )}

      {conditions.length === 0 ? (
        <p className="px-4 pt-2 text-meta text-muted-foreground">No conditions on this vehicle</p>
      ) : (
        <ul className="mt-2 flex flex-col border-t border-border-soft">
          {conditions.map((condition) => {
            const phase = conditionPhase(condition, now);
            const sole = isSoleVehicleCondition(condition, vehicleId);
            return (
              <li key={condition.id} className={cn("flex items-center justify-between gap-2", ROW)}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1">
                    {conditionEffects(condition).map((effect) => (
                      <Tag key={effect} tone={phase === "active" ? "warn" : "idle"}>
                        {effect}
                      </Tag>
                    ))}
                    {!sole && <Tag tone="idle">shared</Tag>}
                  </div>
                  <div className={cn(mono, "mt-0.5 truncate text-meta text-muted-foreground")}>
                    {condition.label ? `${condition.label} · ` : ""}
                    {condition.id} · {conditionTiming(condition, now)}
                  </div>
                </div>
                {sole && (
                  <SquaredButton
                    className="flex-shrink-0"
                    icon={<CloseIcon />}
                    variant="ghost"
                    tone="danger"
                    aria-label={`End condition ${condition.id}`}
                    title="End it now"
                    onClick={() => onRemove(condition.id)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
