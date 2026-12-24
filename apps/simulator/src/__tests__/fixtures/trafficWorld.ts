import fs from "fs";
import os from "os";
import path from "path";
import { vi } from "vitest";
import { FleetManager } from "../../modules/FleetManager";
import { RoadNetwork } from "../../modules/RoadNetwork";
import type { DriveSide } from "../../modules/pathfinding/turns";
import { SimulationClock } from "../../modules/SimulationClock";
import { VehicleManager } from "../../modules/VehicleManager";
import type { Edge, Node, Route, Vehicle, VehicleType } from "../../types";
import { withOverrides, type AppConfig } from "../../utils/config";
import { interpolatePosition } from "../../utils/helpers";
import { SimulationRandom } from "../../utils/simulationRandom";

/** Degrees per metre at the equator, where the test maps lie. */
const DEG = 1 / 111_195;

/** A road through named points. */
export type Way = [points: string[], properties?: Record<string, unknown>];

export interface WorldMap {
  /** Position by name, in metres east and north. */
  at: Record<string, [x: number, y: number]>;
  ways: Way[];
  /** OSM tags of a point. */
  tags?: Record<string, Record<string, unknown>>;
}

const keyOf = ([x, y]: [number, number]): [number, number] => [y * DEG, x * DEG];

export function writeMap({ at, ways, tags = {} }: WorldMap): string {
  const point = (name: string) => {
    const [lat, lon] = keyOf(at[name]);
    return [lon, lat];
  };
  const features = [
    ...ways.map(([points, properties], i) => ({
      type: "Feature",
      properties: { id: `way-${i}`, highway: "residential", maxspeed: "50", ...properties },
      geometry: { type: "LineString", coordinates: points.map(point) },
    })),
    ...Object.entries(tags).map(([name, properties]) => ({
      type: "Feature",
      properties,
      geometry: { type: "Point", coordinates: point(name) },
    })),
  ];
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "traffic-world-")), "map.geojson");
  fs.writeFileSync(file, JSON.stringify({ type: "FeatureCollection", features }));
  return file;
}

/**
 * A few roads with vehicles put exactly where a test wants them, driven by the
 * real engine. Vehicles go nowhere by themselves: no route is ever searched.
 */
export class TrafficWorld {
  readonly network: RoadNetwork;
  readonly vehicles: VehicleManager;
  /** Simulated seconds so far. */
  time = 0;
  private readonly nodes = new Map<string, Node>();

  constructor(
    private readonly map: WorldMap,
    {
      seed = 1,
      config = {},
      driveSide,
    }: { seed?: number; config?: Partial<AppConfig>; driveSide?: DriveSide } = {}
  ) {
    const file = writeMap(map);
    this.network = new RoadNetwork(file, { driveSide });
    fs.rmSync(path.dirname(file), { recursive: true });
    this.vehicles = new VehicleManager(this.network, new FleetManager(), {
      config: withOverrides({
        vehicleCount: 0,
        vehicleTypes: undefined,
        adapterURL: "",
        speedVariation: 0,
        trafficModel: "realistic",
        ...config,
      }),
      random: new SimulationRandom(seed),
      // Midday: hardly any traffic besides the simulated one.
      clock: new SimulationClock({ startHour: 12, speedMultiplier: 1, timelineStart: 0 }),
    });
    vi.spyOn(this.vehicles.routeManager, "setRandomDestination").mockImplementation(() => {});
  }

  get flow() {
    return this.vehicles.trafficFlow;
  }

  private node(name: string): Node {
    let node = this.nodes.get(name);
    if (!node) {
      node = this.network.findNearestNode(keyOf(this.map.at[name]));
      this.nodes.set(name, node);
    }
    return node;
  }

  edge(from: string, to: string): Edge {
    const [a, b] = [this.node(from), this.node(to)];
    const edge = a.connections.find((e) => e.end === b);
    if (!edge) throw new Error(`No road ${from}-${to}`);
    return edge;
  }

  /** The route through the named points. */
  route(...names: string[]): Route {
    const edges = names.slice(1).map((name, i) => this.edge(names[i], name));
    return { edges, distance: edges.reduce((sum, e) => sum + e.distance, 0) };
  }

  /** Puts a vehicle `metres` along the first road of its route. */
  add(id: string, names: string[], metres = 0, type: VehicleType = "car"): Vehicle {
    this.vehicles.spawnVehicle(id, id, type);
    const vehicle = this.vehicles.registry.get(id) as Vehicle;
    this.put(id, names, metres);
    vehicle.speed = 0;
    return vehicle;
  }

  /** Takes a vehicle out of the simulation. */
  remove(id: string): void {
    (this.vehicles.registry.getAll() as Map<string, Vehicle>).delete(id);
  }

  /** Moves a vehicle there, as a relocation or a new dispatch does. */
  put(id: string, names: string[], metres = 0): void {
    const vehicle = this.vehicles.registry.get(id) as Vehicle;
    const route = this.route(...names);
    const previous = vehicle.currentEdge.id;
    vehicle.currentEdge = route.edges[0];
    vehicle.progress = metres / (route.edges[0].distance * 1000);
    vehicle.position = interpolatePosition(
      vehicle.currentEdge.start.coordinates,
      vehicle.currentEdge.end.coordinates,
      vehicle.progress
    );
    vehicle.edgeIndex = 0;
    vehicle.dwellUntil = undefined;
    this.vehicles.registry.moveInEdgeIndex(id, previous, vehicle.currentEdge.id);
    const manager = this.vehicles.routeManager as unknown as {
      setRouteFor(id: string, route: Route): void;
    };
    manager.setRouteFor(id, route);
  }

  /** Advances one step at a time, calling `each` after every step. */
  run(seconds: number, each?: () => void, stepMs = 1000): void {
    for (let t = 0; t < seconds * 1000; t += stepMs) {
      this.vehicles.step(stepMs);
      this.time += stepMs / 1000;
      each?.();
    }
  }

  /** Metres left on the road a vehicle is on. */
  left(id: string): number {
    const { currentEdge, progress } = this.vehicles.registry.get(id) as Vehicle;
    return (1 - progress) * currentEdge.distance * 1000;
  }

  /** Smallest distance between two bumpers in one lane; negative is an overlap. */
  smallestGap(): number {
    let smallest = Infinity;
    for (const { vehicles } of this.flow.occupiedLanes()) {
      for (let i = 1; i < vehicles.length; i++) {
        smallest = Math.min(smallest, vehicles[i - 1].rear - vehicles[i].front);
      }
    }
    return smallest;
  }
}
