import { Router } from "express";
import type { RouteContext } from "./types";
import type { Edge, IncidentType } from "../types";
import { MAX_INCIDENT_SNAP_KM } from "../constants";
import { asyncHandler } from "./helpers";
import { validateBody } from "../middleware/validate";
import { createIncidentSchema, incidentAtPositionSchema } from "../middleware/schemas";

const VALID_INCIDENT_TYPES: IncidentType[] = ["accident", "closure", "construction"];

/** 30 s to 5 min. */
const randomDuration = () => 30_000 + Math.random() * 270_000;
/** 0.3 to 0.8. */
const randomSeverity = () => 0.3 + Math.random() * 0.5;

/**
 * Routes for incident management: CRUD, random generation, position-based creation.
 */
export function createIncidentRoutes(ctx: RouteContext): Router {
  const router = Router();
  const { network, incidentManager } = ctx;

  /** The ids of an edge and, unless the road is one-way, of its other direction. */
  const bothDirections = (edge: Edge): string[] => {
    const opposite = network.getOppositeEdge(edge);
    return opposite ? [edge.id, opposite.id] : [edge.id];
  };

  router.get("/incidents", (_req, res) => {
    const incidents = incidentManager.getActiveIncidents();
    res.json(incidents.map((i) => incidentManager.toDTO(i)));
  });

  router.post(
    "/incidents",
    validateBody(createIncidentSchema),
    asyncHandler(async (req, res) => {
      const { edgeIds, type, duration, severity } = req.body;

      for (const id of edgeIds) {
        if (!network.getEdge(id)) {
          res.status(400).json({ error: `Edge '${id}' not found in network` });
          return;
        }
      }

      const edge = network.getEdge(edgeIds[0]);
      const position: [number, number] = edge
        ? [
            (edge.start.coordinates[0] + edge.end.coordinates[0]) / 2,
            (edge.start.coordinates[1] + edge.end.coordinates[1]) / 2,
          ]
        : [0, 0];
      const incident = incidentManager.createIncident(edgeIds, type, duration, severity, position);
      res.status(201).json(incidentManager.toDTO(incident));
    })
  );

  router.delete("/incidents/:id", (_req, res) => {
    const removed = incidentManager.removeIncident(_req.params.id);
    if (!removed) {
      res.status(404).json({ error: "Incident not found" });
      return;
    }
    res.json({ status: "removed" });
  });

  router.post(
    "/incidents/random",
    asyncHandler(async (_req, res) => {
      const edge = network.getRandomEdge();
      const type = VALID_INCIDENT_TYPES[Math.floor(Math.random() * VALID_INCIDENT_TYPES.length)];
      const position: [number, number] = [
        (edge.start.coordinates[0] + edge.end.coordinates[0]) / 2,
        (edge.start.coordinates[1] + edge.end.coordinates[1]) / 2,
      ];

      const incident = incidentManager.createIncident(
        bothDirections(edge),
        type,
        randomDuration(),
        randomSeverity(),
        position
      );
      res.status(201).json(incidentManager.toDTO(incident));
    })
  );

  router.post(
    "/incidents/at-position",
    validateBody(incidentAtPositionSchema),
    asyncHandler(async (req, res) => {
      const { lat, lng, type, duration, severity } = req.body;

      const nearest = network.findNearestEdge([lat, lng], MAX_INCIDENT_SNAP_KM);
      if (!nearest) {
        res.status(400).json({
          error: `No road found within ${MAX_INCIDENT_SNAP_KM * 1000} m of this point`,
        });
        return;
      }

      const incident = incidentManager.createIncident(
        bothDirections(nearest.edge),
        type,
        // Null is an answer: until removed.
        duration === undefined ? randomDuration() : duration,
        // A closed road is closed, not more or less so.
        severity ?? (type === "closure" ? 1 : randomSeverity()),
        nearest.position
      );
      res.status(201).json(incidentManager.toDTO(incident));
    })
  );

  return router;
}
