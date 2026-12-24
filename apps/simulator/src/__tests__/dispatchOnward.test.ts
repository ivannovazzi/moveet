import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import path from "path";
import { FleetManager } from "../modules/FleetManager";
import type { RouteRequestOptions } from "../modules/PathfindingPool";
import { RoadNetwork } from "../modules/RoadNetwork";
import { RouteManager } from "../modules/RouteManager";
import { TrafficManager } from "../modules/TrafficManager";
import { VehicleManager } from "../modules/VehicleManager";
import { VehicleRegistry } from "../modules/VehicleRegistry";
import type { Edge, Node, Route, StartOptions, Vehicle } from "../types";
import { calculateDistance } from "../utils/helpers";
import { withOverrides } from "../utils/config";
import { SimulationRandom } from "../utils/simulationRandom";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const OPTIONS: StartOptions = {
  updateInterval: 500,
  minSpeed: 20,
  maxSpeed: 60,
  speedVariation: 0,
  acceleration: 5,
  deceleration: 7,
  turnThreshold: 45,
  heatZoneSpeedFactor: 0.5,
  adapterSyncInterval: 1000,
};

interface Search {
  start: Node;
  end: Node;
  arrival?: Edge | null;
  land: (route: Route | null) => void;
}

/**
 * A dispatch takes effect where the vehicle is when the route lands, not where
 * it was when the route was asked for.
 */
describe("dispatching a moving vehicle", () => {
  let network: RoadNetwork;
  let routes: RouteManager;
  let vehicle: Vehicle;
  let searches: Search[];

  beforeEach(() => {
    network = new RoadNetwork(FIXTURE_PATH);
    const registry = new VehicleRegistry(network, new FleetManager(), { vehicleCount: () => 1 });
    registry.loadFromData({ car: 1 });
    routes = new RouteManager(network, registry, new TrafficManager());
    vehicle = registry.getAll().values().next().value as Vehicle;
    searches = [];
    vi.spyOn(network, "findRouteAsync").mockImplementation(
      (start, end, _restricted, arrival, _request?: RouteRequestOptions) =>
        new Promise((land) => searches.push({ start, end, arrival, land }))
    );
  });

  afterEach(() => vi.restoreAllMocks());

  /** Puts the vehicle part-way along its edge. */
  function drive(progress: number): void {
    vehicle.progress = progress;
    const { start, end } = vehicle.currentEdge;
    vehicle.position = [
      start.coordinates[0] + (end.coordinates[0] - start.coordinates[0]) * progress,
      start.coordinates[1] + (end.coordinates[1] - start.coordinates[1]) * progress,
    ];
  }

  function onward(from: Edge, count: number): Route {
    const edges: Edge[] = [];
    let current = from;
    for (let i = 0; i < count; i++) {
      current = network.getConnectedEdges(current).find((e) => e.end.id !== current.start.id)!;
      edges.push(current);
    }
    return { edges, distance: edges.reduce((sum, e) => sum + e.distance, 0) };
  }

  /** Any edge off `route` that does not lead to its start. */
  function elsewhere(old: Edge, route: Route): Edge {
    let edge = network.getRandomEdge();
    while (edge.end.id === old.end.id || route.edges.includes(edge)) edge = network.getRandomEdge();
    return edge;
  }

  const kinds = {
    "one destination": (to: Node) => routes.findAndSetRoutes(vehicle.id, to.coordinates),
    "a trip": (to: Node) =>
      routes.findAndSetWaypointRoutes(vehicle.id, [{ position: to.coordinates }]),
  };

  describe.each(Object.entries(kinds))("to %s", (_name, dispatch) => {
    it("routes from the end of the road it is on and leaves it where it is", async () => {
      drive(0.4);
      const road = vehicle.currentEdge;
      const before = [...vehicle.position];
      const route = onward(road, 3);
      const dispatched = dispatch(route.edges[2].end);
      expect(searches[0].start).toBe(road.end);
      expect(searches[0].arrival).toBe(road);
      searches[0].land(route);

      expect((await dispatched).status).toBe("ok");
      expect(vehicle.position).toEqual(before);
      expect(vehicle.currentEdge).toBe(road);
      expect(vehicle.progress).toBe(0.4);
      expect(routes.getNextEdgeForVehicle(vehicle, routes.getRoute(vehicle.id))?.edge).toBe(
        route.edges[0]
      );
    });

    it("joins the route further on when it has driven onto it meanwhile", async () => {
      drive(0.9);
      const route = onward(vehicle.currentEdge, 3);
      const dispatched = dispatch(route.edges[2].end);
      vehicle.currentEdge = route.edges[1];
      drive(0.2);
      searches[0].land(route);

      expect((await dispatched).status).toBe("ok");
      expect(vehicle.currentEdge).toBe(route.edges[1]);
      expect(vehicle.progress).toBe(0.2);
      expect(vehicle.edgeIndex).toBe(1);
    });

    it("searches again when it has turned off meanwhile", async () => {
      drive(0.9);
      const old = vehicle.currentEdge;
      const route = onward(old, 3);
      const dispatched = dispatch(route.edges[2].end);
      const other = elsewhere(old, route);
      vehicle.currentEdge = other;
      drive(0.3);
      searches[0].land(route);
      await flush();

      expect(searches).toHaveLength(2);
      expect(searches[1].start).toBe(other.end);
      const second = onward(other, 2);
      searches[1].land(second);
      expect((await dispatched).status).toBe("ok");
      expect(vehicle.currentEdge).toBe(other);
      expect(routes.getRoute(vehicle.id)?.edges).toEqual(second.edges);
    });

    it("waits for its route when it keeps outrunning the search", async () => {
      drive(0.5);
      const target = network.getRandomEdge().end;
      const dispatched = dispatch(target);
      for (let i = 0; i < 3; i++) {
        const route = onward(vehicle.currentEdge, 2);
        vehicle.currentEdge = elsewhere(vehicle.currentEdge, route);
        drive(0.5);
        searches[i].land(route);
        await flush();
      }
      expect(searches).toHaveLength(4);
      const held = [...vehicle.position];
      for (let i = 0; i < 100; i++) routes.updateVehicle(vehicle, 1000, OPTIONS);
      expect(vehicle.position).toEqual(held);

      searches[3].land(onward(vehicle.currentEdge, 2));
      expect((await dispatched).status).toBe("ok");
      routes.updateVehicle(vehicle, 1000, OPTIONS);
      expect(vehicle.position).not.toEqual(held);
    });
  });

  it("asks for every leg of a trip at once", async () => {
    drive(0.5);
    const route = onward(vehicle.currentEdge, 6);
    const stops = [1, 3, 5].map((i) => ({ position: route.edges[i].end.coordinates }));
    const trip = routes.findAndSetWaypointRoutes(vehicle.id, stops);
    expect(searches.map((s) => s.end)).toEqual([1, 3, 5].map((i) => route.edges[i].end));
    for (const [i, search] of searches.entries()) {
      const edges = route.edges.slice(i * 2, i * 2 + 2);
      search.land({ edges, distance: edges[0].distance + edges[1].distance });
    }
    expect(await trip).toMatchObject({ status: "ok", waypointCount: 3 });
  });

  it("names the stop it could not reach", async () => {
    const stop = { position: vehicle.currentEdge.end.coordinates };
    const trip = routes.findAndSetWaypointRoutes(vehicle.id, [stop, stop]);
    searches[0].land(onward(vehicle.currentEdge, 1));
    searches[1].land(null);
    expect(await trip).toMatchObject({ status: "error", failedWaypoint: 1 });
  });
});

describe("stops at the same place", () => {
  let network: RoadNetwork;
  let manager: VehicleManager;
  let vehicle: Vehicle;

  beforeEach(() => {
    network = new RoadNetwork(FIXTURE_PATH);
    manager = new VehicleManager(network, new FleetManager(), {
      config: withOverrides({ vehicleCount: 1, vehicleTypes: { car: 1 }, adapterURL: "" }),
      random: new SimulationRandom(5),
      onUnroutedCount: () => undefined,
    });
    vehicle = manager.registry.getAll().values().next().value as Vehicle;
  });

  afterEach(() => network.shutdownWorkers());

  async function arrivals(positions: [number, number][]): Promise<number[]> {
    const reached: number[] = [];
    let done = false;
    manager.on("waypoint:reached", (payload) => reached.push(payload.waypointIndex));
    manager.on("route:completed", () => {
      done = true;
    });
    const trip = await manager.findAndSetWaypointRoutes(
      vehicle.id,
      positions.map((position) => ({ position, dwellTime: 2 }))
    );
    expect(trip.status).toBe("ok");
    for (let i = 0; i < 900 && !done; i++) manager.step(1000);
    expect(done).toBe(true);
    return reached;
  }

  it("serves two in a row without driving off between them", async () => {
    const depot = network.findNearestNode([45.5, -73.57]).coordinates;
    const customer = network.findNearestNode([45.504, -73.564]).coordinates;
    expect(await arrivals([depot, depot, customer, customer])).toEqual([0, 1, 2, 3]);
    expect(calculateDistance(vehicle.position, customer)).toBeLessThan(0.01);
  });

  it("serves one where the vehicle already stands", async () => {
    const here = vehicle.currentEdge.start.coordinates;
    const customer = network.findNearestNode([45.504, -73.564]).coordinates;
    expect(await arrivals([here, customer])).toEqual([0, 1]);
  });

  it("waits at a stop until it opens, then dwells", async () => {
    const [here, customer] = [vehicle.position, network.findNearestNode([45.504, -73.564])];
    const opens = manager.clock.timeline() + 120_000;
    let left = 0;
    manager.on("route:completed", () => {
      left = manager.clock.timeline();
    });
    await manager.findAndSetWaypointRoutes(vehicle.id, [
      { position: [...here], dwellTime: 30, notBefore: opens },
      { position: customer.coordinates, dwellTime: 0 },
    ]);
    while (manager.clock.timeline() < opens + 29_000) manager.step(1000);
    expect(vehicle.position).toEqual(here);
    for (let i = 0; i < 600 && left === 0; i++) manager.step(1000);
    expect(left).toBeGreaterThan(opens + 30_000);
  });

  it("stays where its trip ended when idle vehicles hold", async () => {
    const parked = new VehicleManager(network, new FleetManager(), {
      config: withOverrides({
        vehicleCount: 1,
        vehicleTypes: { car: 1 },
        adapterURL: "",
        idleVehicles: "hold",
      }),
      random: new SimulationRandom(5),
      onUnroutedCount: () => undefined,
    });
    const car = parked.registry.getAll().values().next().value as Vehicle;
    const start = [...car.position];
    for (let i = 0; i < 60; i++) parked.step(1000);
    expect(car.position).toEqual(start);
    expect(car.speed).toBe(0);

    const customer = network.findNearestNode([45.504, -73.564]).coordinates;
    await parked.findAndSetWaypointRoutes(car.id, [{ position: customer, dwellTime: 1 }]);
    for (let i = 0; i < 900; i++) parked.step(1000);
    expect(calculateDistance(car.position, customer)).toBeLessThan(0.01);
    expect(parked.routeManager.getUnroutedVehicleIds()).toEqual([]);
  });

  it("serves one at the end of the road it is on", async () => {
    manager.step(1000);
    expect(vehicle.progress).toBeGreaterThan(0);
    expect(await arrivals([vehicle.currentEdge.end.coordinates])).toEqual([0]);
  });
});

it("never moves a vehicle further than it can drive, however fast time runs", async () => {
  const network = new RoadNetwork(FIXTURE_PATH);
  const manager = new VehicleManager(network, new FleetManager(), {
    config: withOverrides({ vehicleCount: 6, vehicleTypes: { car: 6 }, adapterURL: "" }),
    random: new SimulationRandom(3),
    onUnroutedCount: () => undefined,
  });
  const targets: [number, number][] = [
    [45.5, -73.57],
    [45.504, -73.564],
  ];
  const last = new Map<string, [number, number]>();
  let furthest = 0;
  // 60 simulated seconds pass between two turns of the event loop.
  for (let turn = 0; turn < 60; turn++) {
    for (const vehicle of manager.registry.getAll().values()) {
      const to = targets[turn % 2];
      if (turn % 3 === 0) void manager.findAndSetRoutes(vehicle.id, to);
      else if (turn % 3 === 1) {
        void manager.findAndSetWaypointRoutes(vehicle.id, [
          { position: to, dwellTime: 1 },
          { position: targets[(turn + 1) % 2], dwellTime: 1 },
        ]);
      }
    }
    for (let i = 0; i < 60; i++) {
      manager.step(1000);
      for (const v of manager.registry.getAll().values()) {
        const before = last.get(v.id);
        if (before) furthest = Math.max(furthest, calculateDistance(before, v.position));
        last.set(v.id, [...v.position]);
      }
    }
    await flush();
    for (const v of manager.registry.getAll().values()) {
      furthest = Math.max(furthest, calculateDistance(last.get(v.id)!, v.position));
    }
  }
  await network.shutdownWorkers();
  // A car does 60 km/h at most: 16.7 m in a second.
  expect(furthest).toBeLessThan(0.018);
  expect(furthest).toBeGreaterThan(0.005);
});
