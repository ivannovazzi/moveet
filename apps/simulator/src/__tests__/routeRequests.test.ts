import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "path";
import { FleetManager } from "../modules/FleetManager";
import { RoadNetwork } from "../modules/RoadNetwork";
import { RouteRequestCancelledError, type RouteRequestOptions } from "../modules/PathfindingPool";
import { RouteManager, STALE_ROUTE_ERROR, SUPERSEDED_ROUTE_ERROR } from "../modules/RouteManager";
import { TrafficManager } from "../modules/TrafficManager";
import { VehicleRegistry } from "../modules/VehicleRegistry";
import type { Edge, Incident, Node, Route, StartOptions, Vehicle } from "../types";
import { calculateDistance, interpolatePosition } from "../utils/helpers";
import logger from "../utils/logger";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const OPTIONS = { minSpeed: 1, turnThreshold: 30 } as StartOptions;

interface Search {
  start: Node;
  priority?: string;
  cancelled: boolean;
  land: (route: Route | null) => void;
  fail: (error: Error) => void;
}

/** One vehicle has one route search under way, and only its answer counts. */
describe("route requests per vehicle", () => {
  let network: RoadNetwork;
  let routes: RouteManager;
  let registry: VehicleRegistry;
  let vehicle: Vehicle;
  let searches: Search[];

  beforeEach(() => {
    vi.mocked(logger.warn).mockClear();
    network = new RoadNetwork(FIXTURE_PATH);
    registry = new VehicleRegistry(network, new FleetManager(), { vehicleCount: () => 1 });
    registry.loadFromData({ car: 1 });
    routes = new RouteManager(network, registry, new TrafficManager());
    vehicle = registry.getAll().values().next().value as Vehicle;
    searches = [];
    vi.spyOn(network, "findRouteAsync").mockImplementation(
      (start, _end, _restricted, _arrival, request?: RouteRequestOptions) =>
        new Promise((resolve, reject) => {
          const search: Search = {
            start,
            priority: request?.priority,
            cancelled: false,
            land: resolve,
            fail: reject,
          };
          request?.signal?.addEventListener("abort", () => {
            search.cancelled = true;
            reject(new RouteRequestCancelledError());
          });
          searches.push(search);
        })
    );
  });

  afterEach(() => vi.restoreAllMocks());

  /** A route of `count` connected edges leaving `from`. */
  function path_(from: Edge, count: number): Route {
    const edges: Edge[] = [];
    let current = from;
    for (let i = 0; i < count; i++) {
      current = network.getConnectedEdges(current).find((e) => e.end.id !== current.start.id)!;
      edges.push(current);
    }
    return { edges, distance: edges.reduce((sum, e) => sum + e.distance, 0) };
  }

  function incident(edgeId: string): Incident {
    return {
      id: `on-${edgeId}`,
      edgeIds: [edgeId],
      type: "closure",
      severity: 1,
      speedFactor: 0,
      startTime: 0,
      duration: 1,
      autoClears: true,
      position: [0, 0],
    };
  }

  it("asks once while an idle vehicle's search is still waiting", () => {
    routes.setRandomDestination(vehicle.id);
    routes.setRandomDestination(vehicle.id);
    expect(searches).toHaveLength(1);
    expect(searches[0].priority).toBe("wander");
  });

  it("lets a dispatch replace a random destination, and not the other way round", async () => {
    routes.setRandomDestination(vehicle.id);
    const dispatched = routes.findAndSetRoutes(vehicle.id, vehicle.currentEdge.end.coordinates);
    expect(searches[0].cancelled).toBe(true);
    expect(searches[1].priority).toBe("dispatch");

    routes.setRandomDestination(vehicle.id);
    expect(searches).toHaveLength(2);

    const route = path_(vehicle.currentEdge, 2);
    searches[1].land(route);
    expect((await dispatched).status).toBe("ok");
    expect(routes.getRoute(vehicle.id)).toBe(route);
    expect(routes.getRoutingStats()).toEqual({
      requested: 2,
      routed: 1,
      noRoute: 0,
      superseded: 1,
      failed: 0,
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("applies only the newest of two dispatches", async () => {
    const [a, b] = [vehicle.currentEdge.end, vehicle.currentEdge.start].map((n) => n.coordinates);
    const older = routes.findAndSetRoutes(vehicle.id, a);
    const newer = routes.findAndSetRoutes(vehicle.id, b);
    const route = path_(vehicle.currentEdge, 1);
    searches[1].land(route);

    expect(await older).toMatchObject({ status: "error", error: SUPERSEDED_ROUTE_ERROR });
    expect((await newer).status).toBe("ok");
    expect(routes.getRoute(vehicle.id)).toBe(route);
  });

  it("withdraws the search of a relocated vehicle", async () => {
    const pending = routes.findAndSetRoutes(vehicle.id, vehicle.currentEdge.end.coordinates);
    routes.dropRoute(vehicle.id);
    expect(searches[0].cancelled).toBe(true);
    expect(await pending).toMatchObject({ status: "error", error: STALE_ROUTE_ERROR });
  });

  it("searches again when the vehicle has left the road the route starts from", async () => {
    const old = vehicle.currentEdge;
    routes.setRandomDestination(vehicle.id);
    const found = path_(old, 3);
    // Meanwhile it turned into another road.
    let elsewhere = network.getRandomEdge();
    while (elsewhere.end.id === old.end.id || found.edges.includes(elsewhere)) {
      elsewhere = network.getRandomEdge();
    }
    vehicle.currentEdge = elsewhere;
    searches[0].land(found);
    await flush();

    expect(routes.getRoute(vehicle.id)).toBeUndefined();
    expect(searches[1].start).toBe(elsewhere.end);
    const second = path_(elsewhere, 2);
    searches[1].land(second);
    await flush();
    expect(routes.getRoute(vehicle.id)).toBe(second);
  });

  it("joins the found route where the vehicle already is on it", async () => {
    routes.setRandomDestination(vehicle.id);
    const found = path_(vehicle.currentEdge, 3);
    vehicle.currentEdge = found.edges[1];
    searches[0].land(found);
    await flush();
    expect(routes.getRoute(vehicle.id)).toBe(found);
    expect(vehicle.edgeIndex).toBe(1);
  });

  it("reroutes for an incident announced while the route was being searched", async () => {
    routes.setRandomDestination(vehicle.id);
    const found = path_(vehicle.currentEdge, 3);
    routes.handleIncidentCreated(incident(found.edges[2].id));
    expect(searches).toHaveLength(1);
    searches[0].land(found);
    await flush();
    expect(searches).toHaveLength(2);
    expect(searches[1].priority).toBe("reroute");
  });

  it("does not let a reroute that lands late replace the next leg of a trip", async () => {
    const stop = { position: vehicle.currentEdge.end.coordinates };
    const trip = routes.findAndSetWaypointRoutes(vehicle.id, [stop, stop]);
    const first = path_(vehicle.currentEdge, 3);
    const second = path_(first.edges[2], 2);
    searches[0].land(first);
    await flush();
    searches[1].land(second);
    expect((await trip).status).toBe("ok");

    routes.handleIncidentCreated(incident(first.edges[2].id));
    expect(searches[2].priority).toBe("reroute");
    // It reaches the first stop before the answer comes back.
    vehicle.currentEdge = first.edges[2];
    vehicle.edgeIndex = 2;
    routes.getNextEdgeForVehicle(vehicle, routes.getRoute(vehicle.id) as Route);
    expect(vehicle.currentWaypointIndex).toBe(1);

    expect(searches[2].cancelled).toBe(true);
    searches[2].land(first);
    await flush();
    expect(routes.getRoute(vehicle.id)?.edges).toEqual(second.edges);
  });

  it("still reroutes around an incident after a dispatch that led nowhere", async () => {
    routes.setRandomDestination(vehicle.id);
    const found = path_(vehicle.currentEdge, 3);
    searches[0].land(found);
    await flush();

    const dispatched = routes.findAndSetRoutes(vehicle.id, vehicle.currentEdge.end.coordinates);
    routes.handleIncidentCreated(incident(found.edges[2].id));
    expect(searches).toHaveLength(2);
    searches[1].land(null);
    expect((await dispatched).status).toBe("error");
    expect(searches).toHaveLength(3);
    expect(searches[2].priority).toBe("reroute");
  });

  it("logs the real message of a failed search, rate limited", async () => {
    for (let i = 0; i < 5; i++) {
      routes.setRandomDestination(vehicle.id);
      searches[i].fail(new Error("worker 2 crashed"));
      await flush();
    }
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      `Pathfinding failed for vehicle ${vehicle.id}: worker 2 crashed`
    );
    expect(routes.getRoutingStats()).toMatchObject({ failed: 5, lastError: "worker 2 crashed" });
  });

  it("returns a failed search as a dispatch error instead of throwing", async () => {
    const pending = routes.findAndSetWaypointRoutes(vehicle.id, [
      { position: vehicle.currentEdge.end.coordinates },
    ]);
    searches[0].fail(new Error("worker 2 crashed"));
    expect(await pending).toMatchObject({ status: "error", error: "worker 2 crashed" });
    // The vehicle can be routed again.
    routes.setRandomDestination(vehicle.id);
    expect(searches).toHaveLength(2);
  });

  /**
   * A vehicle that turns round in a dead end drives back on an edge of the same id
   * as the one it came on, and a route may well go into that dead end again.
   */
  describe("for a vehicle on its way back out of a dead end", () => {
    let into: Edge;
    let route: Route;

    beforeEach(() => {
      into = vehicle.currentEdge;
      const out = into.end.connections.find((edge) => edge.end.id === into.start.id) as Edge;
      vehicle.currentEdge = network.getFallbackEdge(into);
      vehicle.progress = 0.1;
      route = { edges: [into, out], distance: into.distance + out.distance };
    });

    /** Metres it is moved by a step of one metre. */
    function step(): number {
      const { start, end } = vehicle.currentEdge;
      vehicle.position = interpolatePosition(start.coordinates, end.coordinates, vehicle.progress);
      const before = vehicle.position;
      vehicle.speed = 3.6;
      routes.updatePositionCore(vehicle, 1000, OPTIONS, routes.getRoute(vehicle.id));
      return calculateDistance(before, vehicle.position) * 1000;
    }

    it("does not take the way in for the way out", async () => {
      const dispatched = routes.findAndSetRoutes(vehicle.id, into.end.coordinates);
      searches[0].land(route);
      await dispatched;
      vehicle.progress = 1 - 0.0005 / into.distance;
      expect(step()).toBeLessThan(1.1);
      expect(vehicle.currentEdge).toBe(into);
    });

    it("searches again when a route from further back leads in there", async () => {
      const back = vehicle.currentEdge;
      vehicle.currentEdge = into.start.connections.find((edge) => edge !== into) as Edge;
      routes.setRandomDestination(vehicle.id);
      vehicle.currentEdge = back;
      searches[0].land(route);
      await flush();
      expect(routes.getRoute(vehicle.id)).toBeUndefined();
      expect(searches).toHaveLength(2);
      expect(searches[1].start).toBe(into.start);
    });
  });
});
