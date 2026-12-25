import { Router } from "express";
import type { RouteContext } from "./types";
import { asyncHandler, streamJsonArray } from "./helpers";
import { validateBody, validateQuery } from "../middleware/validate";
import {
  directionSchema,
  directionsQuerySchema,
  coordinatesSchema,
  searchSchema,
} from "../middleware/schemas";
import { withoutEdges } from "../utils/serializer";
import { VEHICLE_PROFILES } from "../utils/vehicleProfiles";

/**
 * Routes for vehicle management: listing, directions, node/road lookup, search.
 */
export function createVehicleRoutes(ctx: RouteContext): Router {
  const router = Router();
  const { network, vehicleManager, simulationController } = ctx;

  router.get("/vehicle-types", (_req, res) => {
    res.json(VEHICLE_PROFILES);
  });

  router.get(
    "/vehicles",
    asyncHandler(async (_req, res) => {
      const vehicles = await vehicleManager.getVehicles({ lanes: true });
      res.json(vehicles);
    })
  );

  router.get("/directions", validateQuery(directionsQuerySchema), (req, res, next) => {
    const edges = req.query.edges !== "false";
    const replayed = simulationController.getReplayDirections();
    if (edges) {
      const directions = replayed ? [...replayed.values()] : vehicleManager.eachDirection();
      streamJsonArray(res, directions, next);
      return;
    }
    res.json(
      replayed
        ? [...replayed.values()].map(withoutEdges)
        : vehicleManager.getDirections({ edges: false })
    );
  });

  router.get("/directions/:vehicleId", (req, res) => {
    const { vehicleId } = req.params;
    const replayed = simulationController.getReplayDirections();
    const direction = replayed ? replayed.get(vehicleId) : vehicleManager.getDirection(vehicleId);
    if (!direction) {
      // Between two trips a vehicle has no route, and a client cannot know when:
      // that is an answer, not an error. A recording does not say which vehicles
      // it has, so any it has no route for gets the same one.
      if (replayed || vehicleManager.hasVehicle(vehicleId)) res.status(204).end();
      else res.status(404).json({ error: `Vehicle '${vehicleId}' not found` });
      return;
    }
    res.json(direction);
  });

  router.post(
    "/direction",
    validateBody(directionSchema),
    asyncHandler(async (req, res) => {
      const body = req.body;

      // Business-logic validation: vehicle existence + bounding box checks
      const errors: string[] = [];
      const bbox = network.getBoundingBox();
      // Add a margin (~10km) around the network bounding box for coordinate validation.
      // One degree of longitude shrinks by cos(latitude), so the longitude margin is
      // widened accordingly to keep the same ~10km ground distance.
      const MARGIN = 0.1;
      const midLatRad = (((bbox.minLat + bbox.maxLat) / 2) * Math.PI) / 180;
      const LNG_MARGIN = MARGIN / Math.max(Math.cos(midLatRad), 0.01);

      for (let i = 0; i < body.length; i++) {
        const item = body[i];

        // Validate vehicle ID exists
        if (!vehicleManager.hasVehicle(item.id)) {
          errors.push(`[${i}]: vehicle '${item.id}' not found`);
          continue;
        }

        if (Array.isArray(item.waypoints) && item.waypoints.length > 0) {
          // Multi-stop waypoint bounding box validation
          for (let j = 0; j < item.waypoints.length; j++) {
            const wp = item.waypoints[j];
            if (
              wp.lat < bbox.minLat - MARGIN ||
              wp.lat > bbox.maxLat + MARGIN ||
              wp.lng < bbox.minLon - LNG_MARGIN ||
              wp.lng > bbox.maxLon + LNG_MARGIN
            ) {
              errors.push(
                `[${i}].waypoints[${j}]: coordinates (${wp.lat}, ${wp.lng}) are outside the road network bounds`
              );
            }
          }
        } else if (item.lat !== undefined && item.lng !== undefined) {
          // Single-destination bounding box validation
          if (
            item.lat < bbox.minLat - MARGIN ||
            item.lat > bbox.maxLat + MARGIN ||
            item.lng < bbox.minLon - LNG_MARGIN ||
            item.lng > bbox.maxLon + LNG_MARGIN
          ) {
            errors.push(
              `[${i}]: coordinates (${item.lat}, ${item.lng}) are outside the road network bounds`
            );
          }
        }
      }

      if (errors.length > 0) {
        res.status(400).json({ error: "Validation failed", details: errors });
        return;
      }

      const results = await simulationController.setDirections(body);
      res.json({ status: "direction", results });
    })
  );

  router.post(
    "/find-node",
    validateBody(coordinatesSchema),
    asyncHandler(async (req, res) => {
      const { coordinates } = await network.findNearestNode([req.body[1], req.body[0]]);
      res.json([coordinates[1], coordinates[0]]);
    })
  );

  router.post(
    "/find-road",
    validateBody(coordinatesSchema),
    asyncHandler(async (req, res) => {
      const road = await network.findNearestRoad([req.body[1], req.body[0]]);
      res.json(road);
    })
  );

  router.post(
    "/search",
    validateBody(searchSchema),
    asyncHandler(async (req, res) => {
      const results = await network.searchByName(req.body.query);
      res.json(results);
    })
  );

  return router;
}
