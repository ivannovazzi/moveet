import type { AppConfig } from "../../utils/config";
import type { JobAssignmentStrategy } from "@moveet/shared-types";
import type { JobManager } from "../JobManager";
import type { VehicleManager } from "../VehicleManager";
import { DispatchMetrics } from "./DispatchMetrics";
import {
  DispatchRounds,
  type ExternalDispatchStats,
  type FallbackStrategy,
} from "./DispatchRounds";
import { ExternalDispatcher } from "./ExternalDispatcher";

export type { FleetUse } from "./DispatchMetrics";
export type { ExternalDispatchStats, FallbackStrategy } from "./DispatchRounds";
export type { DispatchAnswer, DispatchSnapshot } from "./protocol";

/** How jobs are dispatched in one simulation, and what that costs. */
export interface Dispatch {
  metrics: DispatchMetrics;
  /** Null when no external dispatcher is configured. */
  rounds: DispatchRounds | null;
  fallback: FallbackStrategy;
  intervalSeconds: number;
  dispose(): void;
}

export type DispatchConfig = Pick<
  AppConfig,
  | "dispatchStrategy"
  | "externalDispatchUrl"
  | "externalDispatchToken"
  | "externalDispatchTimeoutMs"
  | "externalDispatchFallback"
  | "externalDispatchIntervalSeconds"
>;

/**
 * Sets up dispatching for a simulation from the operator's settings: the default
 * strategy, the external dispatcher when there is a URL for one, and the
 * measurements. `force` makes every job use one strategy whatever it asks for.
 */
export function setupDispatch(
  jobs: JobManager,
  vehicles: VehicleManager,
  config: DispatchConfig,
  force?: JobAssignmentStrategy
): Dispatch {
  const metrics = new DispatchMetrics(jobs);
  vehicles.engine.addSystem({
    name: "dispatch-metrics",
    afterVehicles: ({ dtMs }) => metrics.step(vehicles.registry.getAll().values(), dtMs),
  });
  jobs.setPace(() => metrics.pace());
  jobs.on("reset", () => metrics.reset());

  const { externalDispatchUrl: url, externalDispatchFallback: fallback } = config;
  const intervalSeconds = config.externalDispatchIntervalSeconds;
  let rounds: DispatchRounds | null = null;
  if (url) {
    const dispatcher = new ExternalDispatcher({
      url,
      token: config.externalDispatchToken,
      timeoutMs: config.externalDispatchTimeoutMs,
    });
    rounds = new DispatchRounds({
      jobs,
      timers: vehicles.timers,
      ask: (snapshot, signal) => dispatcher.ask(snapshot, signal),
      fallback,
      intervalMs: intervalSeconds * 1000,
    });
    jobs.setExternal(rounds);
  }
  if (force === "external" && !rounds) {
    throw new Error("The external strategy needs a dispatcher URL");
  }
  jobs.setStrategy({ default: config.dispatchStrategy ?? (url ? "external" : "nearest"), force });
  return { metrics, rounds, fallback, intervalSeconds, dispose: () => rounds?.dispose() };
}

/** Totals of {@link ExternalDispatchStats.failures} or `rejections`. */
export function countOf(counts: ExternalDispatchStats["failures" | "rejections"]): number {
  return Object.values(counts).reduce((sum, n) => sum + n, 0);
}
