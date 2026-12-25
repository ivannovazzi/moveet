import { useDirectionContext } from "@/data/useData";
import type {
  EtaBreakdown,
  ReplayStatus,
  Route,
  VehicleDirection,
  VehicleEtaUpdate,
} from "@/types";
import client from "@/utils/client";
import { useCallback, useEffect, useRef } from "react";

/** How long the pointer rests on a vehicle before its route is loaded. */
export const HOVER_REST_MS = 80;

export interface DirectionState {
  /** Only the selected and the hovered vehicle's route has its `edges`. */
  route: Route;
  /** Estimated time of arrival in seconds, when the simulator provides it. */
  eta?: number;
  /**
   * How the route's ETA breaks down (driving / stops / turns, plus the weather
   * factor and the learned-speed share it was priced with). Whole-route, fixed
   * at assignment — the LIVE remainder rides the vehicle sample instead.
   */
  etaBreakdown?: EtaBreakdown;
  waypoints?: VehicleDirection["waypoints"];
  currentWaypointIndex?: number;
}

function toState(direction: VehicleDirection): DirectionState {
  return {
    route: direction.route,
    eta: direction.eta,
    etaBreakdown: direction.etaBreakdown,
    waypoints: direction.waypoints,
    currentWaypointIndex: direction.currentWaypointIndex,
  };
}

function buildDirectionMap(directions: VehicleDirection[]): Map<string, DirectionState> {
  const directionMap = new Map<string, DirectionState>();
  for (const direction of directions) {
    directionMap.set(direction.vehicleId, toState(direction));
  }
  return directionMap;
}

/** Whether a route's edges have yet to be loaded. */
export function lacksEdges(direction: DirectionState | undefined): boolean {
  return (
    direction !== undefined && direction.route.edges.length === 0 && direction.route.distance > 0
  );
}

/**
 * Every vehicle's route distance and ETA, plus the edges of the routes that are
 * looked at. A route is about 50 kB of edges: a thousand of them took seconds to
 * parse and most of the heap, to draw one or two.
 */
export function useDirections({ selected, hovered }: { selected?: string; hovered?: string } = {}) {
  const { directions, setDirections } = useDirectionContext();
  /** The vehicles whose edges are kept. */
  const watched = useRef(new Set<string>());
  /** The latest request for each vehicle; an answer to any other is outdated. */
  const requests = useRef(new Map<string, object>());

  const loadRoute = useCallback(
    (vehicleId: string, announced?: VehicleDirection) => {
      const request = {};
      requests.current.set(vehicleId, request);
      client.getDirection(vehicleId).then(({ data, error }) => {
        if (requests.current.get(vehicleId) !== request) return;
        requests.current.delete(vehicleId);
        if (!data && !error) {
          // The trip ended, which the simulator does not announce for every one.
          setDirections((prev) => {
            const updated = new Map(prev);
            return updated.delete(vehicleId) ? updated : prev;
          });
          return;
        }
        const direction = data ?? announced;
        if (!direction) return;
        setDirections((prev) => new Map(prev).set(vehicleId, toState(direction)));
      });
    },
    [setDirections]
  );

  useEffect(() => {
    const next = new Set([selected, hovered].filter((id) => id !== undefined));
    const dropped = [...watched.current].filter((id) => !next.has(id));
    watched.current = next;
    if (dropped.length === 0) return;
    for (const id of dropped) requests.current.delete(id);
    setDirections((prev) => {
      const updated = new Map(prev);
      for (const id of dropped) {
        const direction = prev.get(id);
        if (!direction) continue;
        updated.set(id, { ...direction, route: { ...direction.route, edges: [] } });
      }
      return updated;
    });
  }, [selected, hovered, setDirections]);

  const selectedLacksEdges = selected !== undefined && lacksEdges(directions.get(selected));
  useEffect(() => {
    if (selected !== undefined && selectedLacksEdges && !requests.current.has(selected)) {
      loadRoute(selected);
    }
  }, [selected, selectedLacksEdges, loadRoute]);

  const hoveredLacksEdges = hovered !== undefined && lacksEdges(directions.get(hovered));
  useEffect(() => {
    if (hovered === undefined || !hoveredLacksEdges) return;
    const timer = setTimeout(() => {
      if (!requests.current.has(hovered)) loadRoute(hovered);
    }, HOVER_REST_MS);
    return () => clearTimeout(timer);
  }, [hovered, hoveredLacksEdges, loadRoute]);

  const fetchDirections = useCallback(() => {
    client
      .getDirections({ edges: false })
      .then((directions) => {
        if (!directions.data) return;
        setDirections(buildDirectionMap(directions.data));
      })
      .catch((err) => console.error("Failed to load directions:", err));
  }, [setDirections]);

  useEffect(() => {
    fetchDirections();

    const connectHandler = () => fetchDirections();
    const directionHandler = (direction: VehicleDirection) => {
      // The route on the map stays until the one that replaces it has loaded.
      if (watched.current.has(direction.vehicleId) && lacksEdges(direction)) {
        loadRoute(direction.vehicleId, direction);
        return;
      }
      setDirections((prev) => {
        const updated = new Map(prev);
        updated.set(direction.vehicleId, toState(direction));
        return updated;
      });
    };

    // Routes repriced without changing (the weather factor moved). Patches the
    // ETA figures in place: the routes are untouched, so replacing them would
    // discard nothing but cost a full re-render of every step list.
    const etaHandler = (updates: VehicleEtaUpdate[]) => {
      setDirections((prev) => {
        let changed = false;
        const next = new Map(prev);
        for (const update of updates) {
          const existing = next.get(update.vehicleId);
          if (!existing) continue;
          next.set(update.vehicleId, {
            ...existing,
            eta: update.eta,
            etaBreakdown: update.etaBreakdown,
          });
          changed = true;
        }
        return changed ? next : prev;
      });
    };

    const waypointHandler = (data: { vehicleId: string; waypointIndex: number }) => {
      setDirections((prev) => {
        const existing = prev.get(data.vehicleId);
        if (!existing) return prev;
        const updated = new Map(prev);
        updated.set(data.vehicleId, {
          ...existing,
          currentWaypointIndex: data.waypointIndex,
        });
        return updated;
      });
    };

    const routeHandler = (data: { vehicleId: string }) => {
      requests.current.delete(data.vehicleId);
      setDirections((prev) => {
        if (!prev.has(data.vehicleId)) return prev;
        const updated = new Map(prev);
        updated.delete(data.vehicleId);
        return updated;
      });
    };

    const resetHandler = (data: { directions: VehicleDirection[] }) => {
      requests.current.clear();
      setDirections(buildDirectionMap(data.directions));
    };

    // A recording has routes of its own; the live ones come back when it ends.
    let playing: string | undefined;
    const replayHandler = (status: ReplayStatus) => {
      const next = status.mode === "replay" ? (status.file ?? "") : undefined;
      if (next === playing) return;
      playing = next;
      requests.current.clear();
      fetchDirections();
    };

    client.onReplayStatus(replayHandler);
    client.onConnect(connectHandler);
    client.onDirection(directionHandler);
    client.onEta(etaHandler);
    client.onWaypointReached(waypointHandler);
    client.onRouteCompleted(routeHandler);
    client.onReset(resetHandler);

    return () => {
      client.offReplayStatus(replayHandler);
      client.offConnect(connectHandler);
      client.offDirection(directionHandler);
      client.offEta(etaHandler);
      client.offWaypointReached(waypointHandler);
      client.offRouteCompleted(routeHandler);
      client.offReset(resetHandler);
    };
  }, [setDirections, fetchDirections, loadRoute]);

  return directions;
}
