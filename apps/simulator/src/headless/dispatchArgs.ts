import { z } from "zod";
import type { JobAssignmentStrategy } from "@moveet/shared-types";
import type { FallbackStrategy } from "../modules/dispatch";
import { dispatchUrlProblem } from "../utils/config";
import type { ScenarioRunnerOptions } from "./ScenarioRunner";

/** Thrown for anything the user can fix by re-running with different input. */
export class UsageError extends Error {}

/** Strategies that can decide a whole run. `manual` needs a vehicle per job. */
export const RUN_STRATEGIES = ["nearest", "best_eta", "insertion", "external"] as const;
export type RunStrategy = Extract<JobAssignmentStrategy, (typeof RUN_STRATEGIES)[number]>;

const FALLBACKS = ["nearest", "best_eta", "insertion", "none"] as const;

/** The dispatch options the scenario and benchmark commands share. */
export interface DispatchArgs {
  dispatchUrl?: string;
  dispatchTimeoutMs?: number;
  fallback?: FallbackStrategy;
}

export const DISPATCH_USAGE = `  --dispatch-url <url>       Your own dispatcher, asked who serves what
                             (its token, if any, goes in EXTERNAL_DISPATCH_TOKEN)
  --dispatch-timeout-ms <n>  Real milliseconds it has to answer (default 10000)
  --fallback <strategy>      Who assigns jobs when it fails: nearest (default),
                             best_eta, insertion, or none to leave them waiting`;

/** Reads one of the shared options into `args`; false when `arg` is not one of them. */
export function readDispatchArg(
  arg: string,
  args: DispatchArgs,
  text: (name: string) => string
): boolean {
  switch (arg) {
    case "--dispatch-url": {
      const url = text(arg);
      const problem = dispatchUrlProblem(url);
      if (problem) throw new UsageError(`${arg} ${problem}`);
      args.dispatchUrl = url;
      return true;
    }
    case "--dispatch-timeout-ms": {
      const { data } = z.coerce.number().int().min(1).safeParse(text(arg));
      if (data === undefined) throw new UsageError(`${arg} must be a whole number above 0`);
      args.dispatchTimeoutMs = data;
      return true;
    }
    case "--fallback":
      args.fallback = oneOf(arg, text(arg), FALLBACKS);
      return true;
    default:
      return false;
  }
}

export function oneOf<T extends string>(name: string, value: string, options: readonly T[]): T {
  const found = options.find((option) => option === value);
  if (!found) throw new UsageError(`${name} must be one of: ${options.join(", ")}`);
  return found;
}

/** The runner's dispatch settings; what is not given comes from the environment. */
export function dispatchSettings(
  args: DispatchArgs
): NonNullable<ScenarioRunnerOptions["dispatch"]> {
  const { dispatchUrl, dispatchTimeoutMs, fallback } = args;
  return {
    ...(dispatchUrl === undefined ? {} : { externalDispatchUrl: dispatchUrl }),
    ...(dispatchTimeoutMs === undefined ? {} : { externalDispatchTimeoutMs: dispatchTimeoutMs }),
    ...(fallback === undefined ? {} : { externalDispatchFallback: fallback }),
  };
}
