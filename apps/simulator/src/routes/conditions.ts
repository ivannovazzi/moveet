import { Router } from "express";
import { z } from "zod";
import type { RouteContext } from "./types";
import { validateBody } from "../middleware/validate";
import {
  ConditionConflictError,
  conditionSpecSchema,
  latLonSchema,
  startPointsBodySchema,
} from "../modules/conditions";
import type { RoadNetwork } from "../modules/RoadNetwork";
import type { ConditionSpec, Position, StartPoint } from "../types";

/** Body of `POST /vehicles/:id/relocate`. */
const relocateSchema = z
  .object({
    position: latLonSchema,
    heading: z.number().min(0).max(360).optional(),
    destination: latLonSchema.optional(),
  })
  .strict();

/**
 * True when `position` lies outside the road network's bounding box plus a
 * ~10 km margin, the same tolerance `POST /direction` applies.
 */
function outsideNetwork(network: RoadNetwork, [lat, lon]: Position): boolean {
  const bbox = network.getBoundingBox();
  const margin = 0.1;
  const midLatRad = (((bbox.minLat + bbox.maxLat) / 2) * Math.PI) / 180;
  const lonMargin = margin / Math.max(Math.cos(midLatRad), 0.01);
  return (
    lat < bbox.minLat - margin ||
    lat > bbox.maxLat + margin ||
    lon < bbox.minLon - lonMargin ||
    lon > bbox.maxLon + lonMargin
  );
}

/**
 * Routes for conditions (composable, time-bounded fault layers and parking),
 * start points, and runtime relocation.
 *
 * Bodies go through the same zod schemas as the `CONDITIONS` and
 * `START_POINTS` env vars and the scenario actions.
 */
export function createConditionRoutes(ctx: RouteContext): Router {
  const router = Router();
  const { vehicleManager, jobManager, network } = ctx;
  const { conditions, startPoints } = vehicleManager;

  router.get("/conditions", (_req, res) => {
    res.json(conditions.list());
  });

  router.post("/conditions", validateBody(conditionSpecSchema), (req, res) => {
    try {
      res.status(201).json(conditions.add(req.body as ConditionSpec));
    } catch (error) {
      if (error instanceof ConditionConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      throw error;
    }
  });

  /** Removes every condition: every parked vehicle resumes, every layer lifts. */
  router.delete("/conditions", (_req, res) => {
    res.json({ removed: conditions.clear() });
  });

  router.get("/conditions/:id", (req, res) => {
    const condition = conditions.get(req.params.id as string);
    if (!condition) {
      res.status(404).json({ error: `No condition "${req.params.id}"` });
      return;
    }
    res.json(condition);
  });

  /** Ends one condition now. For a park condition this is "resume". */
  router.delete("/conditions/:id", (req, res) => {
    if (!conditions.remove(req.params.id as string)) {
      res.status(404).json({ error: `No condition "${req.params.id}"` });
      return;
    }
    res.status(204).end();
  });

  router.get("/start-points", (_req, res) => {
    res.json({ startPoints: startPoints.get() });
  });

  /**
   * Replaces the start-point list. It applies to vehicles placed from now on
   * (the next reset, a scenario spawn); use `POST /vehicles/:id/relocate` to
   * move a vehicle that is already on the map.
   */
  router.put("/start-points", validateBody(startPointsBodySchema), (req, res) => {
    const body = req.body as { startPoints: StartPoint[] };
    const outside = body.startPoints
      .map((p, i) => (outsideNetwork(network, p.position) ? i : -1))
      .filter((i) => i >= 0);
    if (outside.length > 0) {
      res.status(400).json({
        error: "Validation failed",
        details: outside.map((i) => `startPoints.${i}.position: outside the road network bounds`),
      });
      return;
    }
    res.json({ startPoints: startPoints.set(body.startPoints) });
  });

  router.post("/vehicles/:id/relocate", validateBody(relocateSchema), (req, res) => {
    const vehicleId = req.params.id as string;
    const body = req.body as z.infer<typeof relocateSchema>;
    if (!vehicleManager.hasVehicle(vehicleId)) {
      res.status(404).json({ error: `Vehicle "${vehicleId}" not found` });
      return;
    }
    // Relocating drops the route, which would strand the job's next stop.
    if (jobManager.isVehicleBusy(vehicleId)) {
      res.status(409).json({ error: `Vehicle "${vehicleId}" is on a job; cancel it first` });
      return;
    }
    if (outsideNetwork(network, body.position)) {
      res.status(400).json({
        error: "Validation failed",
        details: ["position: outside the road network bounds"],
      });
      return;
    }
    res.json(vehicleManager.relocate(vehicleId, body));
  });

  return router;
}
