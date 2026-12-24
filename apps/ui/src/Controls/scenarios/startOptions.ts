import { useSyncExternalStore } from "react";
import type { RepeatableRunOptions, ScenarioRunStrategy, ScenarioStartOptions } from "@/types";

/** What the start form holds, as typed. An empty text means "leave it". */
export interface StartForm {
  mode: "live" | "repeatable";
  strategy: ScenarioRunStrategy | "";
  tempo: string;
  /** Fleet size of a live run: empty keeps the vehicles on the map. */
  liveVehicles: string;
  /** Fleet size of a repeatable run: empty takes the suggested one. */
  vehicles: string;
  seed: string;
}

const EMPTY: StartForm = {
  mode: "live",
  strategy: "",
  tempo: "",
  liveVehicles: "",
  vehicles: "",
  seed: "",
};

/**
 * Kept outside the panel, like the editor's draft: comparing strategies means
 * going back and forth between this form and the runs.
 */
let form = EMPTY;
const listeners = new Set<() => void>();
const getForm = () => form;

export function setStartForm(patch: Partial<StartForm>): void {
  form = { ...form, ...patch };
  for (const listener of listeners) listener();
}

export const resetStartForm = () => setStartForm(EMPTY);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useStartForm(): StartForm {
  return useSyncExternalStore(subscribe, getForm, getForm);
}

export const DEFAULT_SEED = 1;
/** Largest whole number a browser and the simulator read the same. */
const MAX_SEED = Number.MAX_SAFE_INTEGER;

function wholeNumberProblem(text: string, max: number): string | undefined {
  if (text.trim() === "") return undefined;
  const n = Number(text);
  return Number.isInteger(n) && n >= 0 && n <= max
    ? undefined
    : `Use a whole number from 0 to ${max.toLocaleString("en")}`;
}

/** What has to be corrected before a run can start, by field. */
export function problemsOf(
  { mode, liveVehicles, vehicles, seed }: StartForm,
  maxVehicles: number
): { vehicles?: string; seed?: string } {
  return mode === "live"
    ? { vehicles: wholeNumberProblem(liveVehicles, maxVehicles) }
    : {
        vehicles: wholeNumberProblem(vehicles, maxVehicles),
        seed: wholeNumberProblem(seed, MAX_SEED),
      };
}

export function liveOptions({ strategy, liveVehicles, tempo }: StartForm): ScenarioStartOptions {
  return {
    ...(strategy ? { strategy } : {}),
    ...(liveVehicles.trim() ? { vehicles: Number(liveVehicles) } : {}),
    ...(tempo ? { speedMultiplier: Number(tempo) } : {}),
  };
}

export function repeatableOptions(
  { strategy, vehicles, seed }: StartForm,
  suggestedVehicles: number
): RepeatableRunOptions {
  return {
    ...(strategy ? { strategy } : {}),
    vehicles: vehicles.trim() ? Number(vehicles) : suggestedVehicles,
    seed: seed.trim() ? Number(seed) : DEFAULT_SEED,
  };
}
