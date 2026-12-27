import { useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { STRATEGY } from "@/lib/scenarioRuns";
import { NativeSelect } from "@/components/Inputs";
import { Button } from "@/components/ui/button";
import { Play } from "@/components/Icons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mono } from "@/Dock/DockPanelKit";
import { SPEED_PRESETS } from "@/Dock/tempoScale";
import type { ScenarioStartChoices } from "@/types";
import { inputClass } from "./editor/SchemaForm";
import {
  DEFAULT_SEED,
  problemsOf,
  setStartForm,
  useStartForm,
  type StartForm as Form,
} from "./startOptions";

const MODES: Array<{ value: Form["mode"]; label: string; hint: string }> = [
  {
    value: "live",
    label: "Live",
    hint: "Plays on the map, among the vehicles and traffic already there. It is paced by real time, so two live runs never match exactly.",
  },
  {
    value: "repeatable",
    label: "Repeatable",
    hint: "Runs in the background on its own copy of the map, and leaves the live simulation alone. The same seed gives the same result.",
  },
];

export interface StartFormProps {
  choices: ScenarioStartChoices;
  /** Fleet of a repeatable run when none is given. */
  suggestedVehicles: number;
  /** The scenario spawns vehicles itself. */
  ownFleet: boolean;
  onStart: () => Promise<void>;
}

/** How to run the loaded scenario: live or from a seed, dispatched by what, with how many vehicles. */
export default function StartForm({
  choices,
  suggestedVehicles,
  ownFleet,
  onStart,
}: StartFormProps) {
  const id = useId();
  const form = useStartForm();
  const live = form.mode === "live";
  const problems = problemsOf(form, choices.maxVehicles);
  const invalid = Object.values(problems).some(Boolean);
  const fixedFleet = live && choices.fleetSource === "adapter";
  // One that is no longer offered (the simulator restarted without its dispatcher).
  const strategy = choices.strategies.find((name) => name === form.strategy) ?? "";
  const asksOutside = (strategy || choices.defaultStrategy) === "external";

  return (
    <form
      aria-label="Start options"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid) void onStart();
      }}
    >
      <fieldset className="flex gap-1">
        <legend className="sr-only">Kind of run</legend>
        {MODES.map(({ value, label }) => (
          <label
            key={value}
            className={cn(
              "flex min-h-7 cursor-pointer items-center rounded-md px-2.5 text-meta font-medium transition-[color,background-color] duration-fast ease-standard",
              "has-focus-visible:outline-2 has-focus-visible:outline-ring",
              form.mode === value
                ? "bg-foreground/[0.08] text-foreground shadow-[inset_0_0_0_var(--hairline)_var(--color-border)]"
                : "text-muted-foreground hover:bg-hover hover:text-foreground"
            )}
          >
            <input
              type="radio"
              name={`${id}-mode`}
              value={value}
              checked={form.mode === value}
              onChange={() => setStartForm({ mode: value })}
              className="sr-only"
              aria-describedby={`${id}-hint`}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <p id={`${id}-hint`} className="text-meta text-muted-foreground">
        {MODES.find(({ value }) => value === form.mode)!.hint}
      </p>

      <Row
        id={`${id}-strategy`}
        label="Dispatch jobs by"
        hint={
          !live && asksOutside
            ? "The result repeats only if your dispatcher gives the same answers."
            : undefined
        }
      >
        <NativeSelect
          id={`${id}-strategy`}
          className="w-full"
          value={strategy}
          onChange={(e) => setStartForm({ strategy: e.target.value as Form["strategy"] })}
        >
          <option value="">As the scenario says ({STRATEGY[choices.defaultStrategy]})</option>
          {choices.strategies.map((name) => (
            <option key={name} value={name}>
              {STRATEGY[name]}
            </option>
          ))}
        </NativeSelect>
      </Row>

      <Row
        id={`${id}-vehicles`}
        label="Vehicles at start"
        error={problems.vehicles}
        hint={
          fixedFleet
            ? "The fleet comes from the adapter, so its size is set there."
            : live && form.liveVehicles.trim()
              ? "Starts over with a new fleet: vehicles, jobs and incidents on the map go."
              : ownFleet
                ? "The scenario adds its own vehicles to these."
                : undefined
        }
      >
        <Input
          id={`${id}-vehicles`}
          type="number"
          inputMode="numeric"
          min={0}
          max={choices.maxVehicles}
          className={cn(inputClass, mono)}
          placeholder={live ? `Keep the ${choices.vehicles} there are` : String(suggestedVehicles)}
          disabled={fixedFleet}
          aria-invalid={problems.vehicles !== undefined}
          aria-describedby={`${id}-vehicles-note`}
          value={fixedFleet ? "" : live ? form.liveVehicles : form.vehicles}
          onChange={(e) =>
            setStartForm(live ? { liveVehicles: e.target.value } : { vehicles: e.target.value })
          }
        />
      </Row>

      {live ? (
        <Row id={`${id}-tempo`} label="Tempo">
          <NativeSelect
            id={`${id}-tempo`}
            className="w-full"
            value={form.tempo}
            onChange={(e) => setStartForm({ tempo: e.target.value })}
          >
            <option value="">Leave as it is</option>
            {SPEED_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {preset}× until the run ends
              </option>
            ))}
          </NativeSelect>
        </Row>
      ) : (
        <Row id={`${id}-seed`} label="Seed" error={problems.seed}>
          <Input
            id={`${id}-seed`}
            type="number"
            inputMode="numeric"
            min={0}
            className={cn(inputClass, mono)}
            placeholder={String(DEFAULT_SEED)}
            aria-invalid={problems.seed !== undefined}
            aria-describedby={`${id}-seed-note`}
            value={form.seed}
            onChange={(e) => setStartForm({ seed: e.target.value })}
          />
        </Row>
      )}

      <Button
        size="sm"
        type="submit"
        variant="default"
        disabled={invalid}
        className="mt-1 self-start"
        aria-label={live ? "Start scenario" : "Start repeatable run"}
      >
        <Play className="size-3.5" />
        Start
      </Button>
    </form>
  );
}

function Row({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-x-3 gap-y-1">
      <Label htmlFor={id} className="text-meta font-normal text-muted-foreground">
        {label}
      </Label>
      {children}
      {(error ?? hint) && (
        <p
          id={`${id}-note`}
          className={cn(
            "col-span-2 text-meta",
            error ? "text-status-error" : "text-muted-foreground"
          )}
        >
          {error ?? hint}
        </p>
      )}
    </div>
  );
}
