import { Router } from "express";
import type { DispatchStatus } from "@moveet/shared-types";
import type { Dispatch } from "../modules/dispatch";
import type { JobManager } from "../modules/JobManager";

export interface DispatchRouteContext {
  jobManager: JobManager;
  dispatch: Dispatch;
}

/**
 * How jobs are being dispatched, read-only. Where the external dispatcher is
 * comes from the operator's configuration alone: it is neither shown here nor
 * can it be set through any route.
 */
export function createDispatchRoutes({ jobManager, dispatch }: DispatchRouteContext): Router {
  const router = Router();

  router.get("/dispatch", (_req, res) => {
    const { rounds, fallback, intervalSeconds, metrics } = dispatch;
    const status: DispatchStatus = {
      strategy: jobManager.defaultStrategy,
      external: rounds && { fallback, intervalSeconds, ...rounds.getStats() },
      fleetUse: metrics.totals(),
      vehicles: jobManager.roster().map((vehicle) => {
        const plan = jobManager.planOf(vehicle.id);
        return {
          id: vehicle.id,
          name: vehicle.name,
          capacity: jobManager.capacityOf(vehicle),
          load: jobManager.loadOf(vehicle.id),
          ...(plan?.serviceEndsAt === undefined ? {} : { busyUntil: plan.serviceEndsAt }),
          stops: [...(plan?.stops ?? [])],
        };
      }),
    };
    res.json(status);
  });

  return router;
}
