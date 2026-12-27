import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { simulatedNow } from "@/lib/simulatedTime";
import { NativeSelect, SquaredButton } from "@/components/Inputs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CHIP_GROUP,
  Chip,
  Eyebrow,
  LList,
  LRow,
  Tag,
  mono,
  type SevTone,
} from "@/Dock/DockPanelKit";
import { count } from "@/lib/plural";
import {
  PanelEmptyState,
  PanelErrorState,
  PanelLoadingState,
  PanelToolbar,
} from "./PanelPrimitives";
import { CloseIcon, TimerIcon } from "@/components/Icons";
import { FAULT_PRESETS } from "@/lib/faultPresets";
import {
  VEHICLE_TYPES,
  buildConditionSpec,
  conditionEffects,
  conditionPhase,
  conditionTiming,
  describeTarget,
  type ConditionPhase,
  type TargetMode,
} from "@/lib/conditions";
import type { UseConditions } from "@/hooks/useConditions";
import type { Fleet, VehicleType } from "@/types";

const PHASE_TONE: Record<ConditionPhase, SevTone> = {
  active: "warn",
  scheduled: "accent",
  pending: "idle",
  expired: "idle",
};

const PHASE_LABEL: Record<ConditionPhase, string> = {
  active: "Active",
  scheduled: "Scheduled",
  pending: "Pending",
  expired: "Expired",
};

const TARGET_MODES: { value: TargetMode; label: string }[] = [
  { value: "all", label: "All" },
  { value: "vehicles", label: "Vehicles" },
  { value: "fleets", label: "Fleets" },
  { value: "types", label: "Types" },
];

/** Presets offered as effects. "Worst case" is a stress test for the always-on faults. */
const EFFECT_PRESETS = FAULT_PRESETS.filter((p) => p.id !== "worst-case");

export interface ConditionsPanelProps {
  conditions: UseConditions;
  /** Roster, to name targets and to pick vehicles. */
  vehicles: { id: string; name: string }[];
  fleets: Fleet[];
  /** Pre-filled when targeting vehicles. */
  selectedVehicleId?: string;
}

function toggle<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** Parses a number field; empty means "not set". */
function parseOptional(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Conditions as an operator surface: what is in force on which vehicles and
 * for how long, and a form to put a new one in force.
 *
 * A condition is a situation, not a device setting: "weak signal on the north
 * fleet for ten minutes", "unit 7 parked until resumed". So the form asks the
 * three questions a situation has (who, what, when) and borrows its "what"
 * from the same presets the always-on faults arm, plus parking. Arbitrary fault
 * tuning stays on the REST API.
 */
export default function ConditionsPanel({
  conditions: api,
  vehicles,
  fleets,
  selectedVehicleId,
}: ConditionsPanelProps) {
  const { conditions, loading, error } = api;
  const [now, setNow] = useState(() => simulatedNow());

  // One shared 1 Hz tick for every countdown, only while something counts.
  const counting = conditions.some((c) => c.startsAt !== undefined || c.endsAt !== undefined);
  useEffect(() => {
    if (!counting) return;
    setNow(simulatedNow());
    const interval = setInterval(() => setNow(simulatedNow()), 1000);
    return () => clearInterval(interval);
  }, [counting]);

  const names = useMemo(
    () => ({
      vehicles: new Map(vehicles.map((v) => [v.id, v.name])),
      fleets: new Map(fleets.map((f) => [f.id, f.name])),
    }),
    [vehicles, fleets]
  );

  // ── Form state ──────────────────────────────────────────────────
  const [targetMode, setTargetMode] = useState<TargetMode>("all");
  const [vehicleIds, setVehicleIds] = useState<string[]>([]);
  const [fleetIds, setFleetIds] = useState<string[]>([]);
  const [vehicleTypes, setVehicleTypes] = useState<VehicleType[]>([]);
  const [share, setShare] = useState("100");
  const [presetIds, setPresetIds] = useState<string[]>([]);
  const [park, setPark] = useState(false);
  const [delay, setDelay] = useState("");
  const [duration, setDuration] = useState("");
  const [label, setLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const spec = buildConditionSpec({
    targetMode,
    vehicleIds,
    fleetIds,
    vehicleTypes,
    sharePercent: parseOptional(share) ?? 100,
    profiles: EFFECT_PRESETS.filter((p) => presetIds.includes(p.id)).map((p) => p.profile),
    park,
    delaySeconds: parseOptional(delay),
    durationMinutes: parseOptional(duration),
    label,
  });
  const invalid = "error" in spec ? spec.error : null;

  const chooseTarget = (mode: TargetMode) => {
    setTargetMode(mode);
    // Targeting vehicles with one already selected: start from that one.
    if (mode === "vehicles" && vehicleIds.length === 0 && selectedVehicleId) {
      setVehicleIds([selectedVehicleId]);
    }
  };

  const submit = async () => {
    if ("error" in spec) return;
    setSubmitting(true);
    const created = await api.create(spec);
    setSubmitting(false);
    if (!created) return;
    // Keep the target (the next condition often hits the same vehicles);
    // clear what it does and when.
    setPresetIds([]);
    setPark(false);
    setDelay("");
    setDuration("");
    setLabel("");
  };

  if (loading && conditions.length === 0 && !error) {
    return <PanelLoadingState>Reading conditions…</PanelLoadingState>;
  }

  const activeCount = conditions.filter((c) => conditionPhase(c, now) === "active").length;
  const available = vehicles.filter((v) => !vehicleIds.includes(v.id));

  return (
    <div className="flex flex-col">
      {/* ── Live conditions ─────────────────────────────────────── */}
      <PanelToolbar
        summary={
          conditions.length === 0
            ? "None in force"
            : `${activeCount} of ${count(conditions.length, "condition")} in force`
        }
      >
        {conditions.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void api.clear()}
            title="End every condition: parked vehicles resume, every fault layer lifts"
          >
            Clear all
          </Button>
        )}
      </PanelToolbar>

      {error ? (
        <div className="px-4 pt-3">
          <PanelErrorState>{error}</PanelErrorState>
        </div>
      ) : null}

      {conditions.length === 0 ? (
        <PanelEmptyState icon={<TimerIcon />} title="No conditions">
          Park vehicles or weaken their devices for a while. Put one in force below, or from a
          vehicle card.
        </PanelEmptyState>
      ) : (
        <LList>
          {conditions.map((condition) => {
            const phase = conditionPhase(condition, now);
            const effects = conditionEffects(condition);
            return (
              <LRow
                key={condition.id}
                primary={
                  <>
                    {condition.label ?? effects.join(" · ")}{" "}
                    <span className={cn(mono, "font-normal text-muted-foreground")}>
                      {condition.id}
                    </span>
                  </>
                }
                badge={<Tag tone={PHASE_TONE[phase]}>{PHASE_LABEL[phase]}</Tag>}
                secondary={
                  <span>
                    {describeTarget(condition.target, names)} · {conditionTiming(condition, now)}
                    {condition.label ? ` · ${effects.join(", ")}` : ""}
                  </span>
                }
                meta={
                  <>
                    <SquaredButton
                      className="flex-shrink-0"
                      icon={<CloseIcon />}
                      variant="ghost"
                      tone="danger"
                      aria-label={`End condition ${condition.id}`}
                      title={condition.park ? "End it now: its vehicles resume" : "End it now"}
                      onClick={() => void api.remove(condition.id)}
                    />
                  </>
                }
              />
            );
          })}
        </LList>
      )}

      {/* ── New condition ───────────────────────────────────────── */}
      <form
        className="flex flex-col gap-2.5 border-t border-border-soft px-4 py-3"
        aria-label="New condition"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Eyebrow>New condition</Eyebrow>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta text-muted-foreground">Target</span>
            <div className={CHIP_GROUP} role="group" aria-label="Target">
              {TARGET_MODES.map((mode) => (
                <Chip
                  key={mode.value}
                  pressed={targetMode === mode.value}
                  onClick={() => chooseTarget(mode.value)}
                >
                  {mode.label}
                </Chip>
              ))}
            </div>
          </div>

          {targetMode === "vehicles" && (
            <div className="flex flex-col gap-1.5">
              <NativeSelect
                value=""
                aria-label="Add vehicle to target"
                disabled={available.length === 0}
                onChange={(e) => {
                  if (e.target.value) setVehicleIds((prev) => [...prev, e.target.value]);
                }}
                className="w-full"
              >
                <option value="">
                  {available.length === 0 ? "No more vehicles" : "Add vehicle…"}
                </option>
                {available.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </NativeSelect>
              {vehicleIds.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {vehicleIds.map((id) => (
                    <Chip
                      key={id}
                      pressed
                      title="Remove from target"
                      onClick={() => setVehicleIds((prev) => prev.filter((x) => x !== id))}
                    >
                      {names.vehicles.get(id) ?? id} ×
                    </Chip>
                  ))}
                </div>
              )}
            </div>
          )}

          {targetMode === "fleets" &&
            (fleets.length === 0 ? (
              <p className="text-meta text-muted-foreground">
                No fleets yet. Create one under Fleet › Groups.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1" role="group" aria-label="Fleets">
                {fleets.map((fleet) => (
                  <Chip
                    key={fleet.id}
                    pressed={fleetIds.includes(fleet.id)}
                    onClick={() => setFleetIds((prev) => toggle(prev, fleet.id))}
                  >
                    {fleet.name}
                  </Chip>
                ))}
              </div>
            ))}

          {targetMode === "types" && (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Vehicle types">
              {VEHICLE_TYPES.map((type) => (
                <Chip
                  key={type}
                  pressed={vehicleTypes.includes(type)}
                  onClick={() => setVehicleTypes((prev) => toggle(prev, type))}
                >
                  {type}
                </Chip>
              ))}
            </div>
          )}

          <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
            <span title="A seeded, repeatable share of the matched vehicles">Share (%)</span>
            <Input
              type="number"
              min={1}
              max={100}
              value={share}
              aria-label="Share of matched vehicles in percent"
              onChange={(e) => setShare(e.target.value)}
              className={cn(mono, "h-7 w-16 text-meta")}
            />
          </label>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-meta text-muted-foreground">Effects</span>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Effects">
            <Chip
              pressed={park}
              title="Hold the vehicle where it is: speed 0, its route kept for later"
              onClick={() => setPark((p) => !p)}
            >
              Park
            </Chip>
            {EFFECT_PRESETS.map((preset) => (
              <Chip
                key={preset.id}
                pressed={presetIds.includes(preset.id)}
                title={preset.hint}
                onClick={() => setPresetIds((prev) => toggle(prev, preset.id))}
              >
                {preset.label}
              </Chip>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
            <span>Delay (s)</span>
            <Input
              type="number"
              min={0}
              value={delay}
              placeholder="0"
              aria-label="Delay in seconds"
              onChange={(e) => setDelay(e.target.value)}
              className={cn(mono, "h-7 w-16 text-meta")}
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
            <span>For (min)</span>
            <Input
              type="number"
              min={0}
              step="any"
              value={duration}
              placeholder="∞"
              title="Empty: until removed"
              aria-label="Duration in minutes"
              onChange={(e) => setDuration(e.target.value)}
              className={cn(mono, "h-7 w-16 text-meta")}
            />
          </label>
        </div>

        <div className="flex items-center gap-2">
          <Input
            type="text"
            value={label}
            maxLength={200}
            placeholder="Label (optional)"
            aria-label="Condition label"
            onChange={(e) => setLabel(e.target.value)}
            className="h-7 min-w-0 flex-1 text-meta"
          />
          <Button
            type="submit"
            variant="default"
            size="sm"
            disabled={invalid !== null || submitting}
            title={invalid ?? undefined}
          >
            {submitting ? "Creating…" : "Put in force"}
          </Button>
        </div>
        <p className={cn(mono, "text-meta text-muted-foreground")} aria-live="polite">
          {invalid ??
            (!("error" in spec) &&
              `${describeTarget(spec.target, names)} · ${conditionEffects(spec).join(", ")}`)}
        </p>
      </form>
    </div>
  );
}
