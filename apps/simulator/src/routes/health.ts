import { Router } from "express";
import type { AdapterSyncManager } from "../modules/AdapterSyncManager";
import type { SimulationController } from "../modules/SimulationController";

export interface HealthContext {
  network: unknown;
  simulationController: Pick<SimulationController, "getStatus">;
  adapterSync: Pick<AdapterSyncManager, "isEnabled" | "isConnected">;
}

/** `GET /health`: whether the server is up, and what it is connected to. */
export function createHealthRoutes({
  network,
  simulationController,
  adapterSync,
}: HealthContext): Router {
  const router = Router();
  const startedAt = Date.now();

  router.get("/health", (_req, res) => {
    const { ready, routingError } = simulationController.getStatus();
    res.json({
      status: "ok",
      uptime: Math.floor((Date.now() - startedAt) / 1000),
      subsystems: {
        roadNetwork: !!network,
        simulation: ready,
        // Why it does not work is in `/status`: this route is open to everybody,
        // and the reason can name a path on the server.
        pathfinding: routingError === undefined,
      },
      // Tells an adapter that is down (configured, not connected) from none at all.
      adapterConfigured: adapterSync.isEnabled(),
      adapterConnected: adapterSync.isConnected(),
    });
  });

  return router;
}

export default createHealthRoutes;
