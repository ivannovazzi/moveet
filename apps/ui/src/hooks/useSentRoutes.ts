import { useEffect, useState } from "react";
import client from "@/utils/client";
import { invertLatLng } from "@/utils/coordinates";
import type { DirectionResult, Route, VehicleDirection } from "@/types";

type LngLat = [number, number];
/** Route by vehicle id, in map order. */
export type SentRoutes = ReadonlyMap<string, LngLat[]>;

/**
 * Most routes loaded for one dispatch. A route is about 50 kB, and beyond this
 * many lines nobody can tell them apart.
 */
export const MAX_SENT_ROUTES = 24;

const NO_ROUTES: SentRoutes = new Map();

function pathOf({ edges }: Route): LngLat[] {
  const nodes = edges.map((edge) => edge.start);
  if (edges.length > 0) nodes.push(edges[edges.length - 1].end);
  return nodes.map((node) => invertLatLng(node.coordinates) as LngLat);
}

/**
 * The routes of the vehicles a dispatch has just sent, followed when they are
 * rerouted and dropped when they arrive.
 */
export function useSentRoutes(results: DirectionResult[]): SentRoutes {
  const [routes, setRoutes] = useState(NO_ROUTES);

  useEffect(() => {
    const sent = new Set(
      results
        .filter((result) => result.status === "ok")
        .slice(0, MAX_SENT_ROUTES)
        .map((result) => result.vehicleId)
    );
    if (sent.size === 0) return;

    /** The latest request for each vehicle; an answer to any other is outdated. */
    const requests = new Map<string, object>();
    const load = (vehicleId: string) => {
      const request = {};
      requests.set(vehicleId, request);
      client.getDirection(vehicleId).then(({ data }) => {
        if (!data || requests.get(vehicleId) !== request) return;
        const path = pathOf(data.route);
        if (path.length > 1) setRoutes((prev) => new Map(prev).set(vehicleId, path));
      });
    };
    for (const vehicleId of sent) load(vehicleId);

    const onDirection = ({ vehicleId }: VehicleDirection) => {
      if (sent.has(vehicleId)) load(vehicleId);
    };
    const onArrived = ({ vehicleId }: { vehicleId: string }) => {
      // Where it goes from here was not part of the dispatch.
      if (!sent.delete(vehicleId)) return;
      requests.delete(vehicleId);
      setRoutes((prev) => {
        const next = new Map(prev);
        next.delete(vehicleId);
        return next;
      });
    };
    client.onDirection(onDirection);
    client.onRouteCompleted(onArrived);
    return () => {
      requests.clear();
      client.offDirection(onDirection);
      client.offRouteCompleted(onArrived);
      setRoutes(NO_ROUTES);
    };
  }, [results]);

  return routes;
}
