import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { Simulation } from "../simulation/Simulation";
import type { Edge, Vehicle } from "../types";
import { writeMap } from "./fixtures/trafficWorld";

const DEG = 1 / 111_195;

/** Two squares of streets joined by one bridge. */
const AT: Record<string, [number, number]> = {
  a1: [0, 0],
  a2: [300, 0],
  a3: [300, 300],
  a4: [0, 300],
  b1: [600, 0],
  b2: [900, 0],
  b3: [900, 300],
  b4: [600, 300],
};
const WAYS = ["a1 a2 a3 a4 a1", "b1 b2 b3 b4 b1", "a2 b1"];

describe("a closure with no way round it", () => {
  let geojsonPath: string;
  let simulation: Simulation;

  beforeAll(() => {
    geojsonPath = writeMap({ at: AT, ways: WAYS.map((way) => [way.split(" ")]) });
  });
  afterAll(() => fs.rmSync(path.dirname(geojsonPath), { recursive: true }));
  afterEach(() => simulation.dispose());

  const place = (name: string): [number, number] => [AT[name][1] * DEG, AT[name][0] * DEG];

  async function build(idleVehicles: "hold" | "roam"): Promise<Vehicle> {
    simulation = new Simulation({
      geojsonPath,
      // Starts on one of the squares, not on the bridge.
      seed: 2,
      lockstep: true,
      config: { vehicleCount: 1, vehicleTypes: undefined, adapterURL: "", idleVehicles },
    });
    await simulation.ready();
    const [vehicle] = simulation.vehicles.registry.getAll().values();
    const { start, end } = vehicle.currentEdge;
    expect(start.coordinates[1] < 301 * DEG).toBe(end.coordinates[1] < 301 * DEG);
    return vehicle;
  }

  const bridge = (): Edge => {
    const node = simulation.network.findNearestNode(place("a2"));
    const far = simulation.network.findNearestNode(place("b1"));
    return node.connections.find((edge) => edge.end === far) as Edge;
  };
  const closeBridge = () => {
    const there = bridge();
    const back = simulation.network.getOppositeEdge(there) as Edge;
    return simulation.incidents.createIncident([there.id, back.id], "closure", null);
  };
  const side = (vehicle: Vehicle) =>
    vehicle.position[1] / DEG < 301 ? "a" : vehicle.position[1] / DEG > 599 ? "b" : "bridge";
  const across = (vehicle: Vehicle) => (side(vehicle) === "a" ? "b3" : "a4");

  it("holds a dispatched vehicle at the barrier until the road opens", async () => {
    const vehicle = await build("hold");
    const from = side(vehicle);
    const target = across(vehicle);
    const sent = simulation.vehicles.routeManager.findAndSetRoutes(vehicle.id, place(target));
    await simulation.settle();
    await sent;
    const incident = closeBridge();
    await simulation.settle();
    for (let i = 0; i < 300; i++) {
      await simulation.advance(1_000);
      expect(side(vehicle)).toBe(from);
    }
    expect(vehicle.speed).toBe(0);

    simulation.incidents.removeIncident(incident.id);
    for (let i = 0; i < 300; i++) await simulation.advance(1_000);
    expect(side(vehicle)).toBe(target[0]);
  });

  it("sends a vehicle nobody dispatched somewhere else", async () => {
    const vehicle = await build("roam");
    const from = side(vehicle);
    closeBridge();
    const visited = new Set<string>();
    for (let i = 0; i < 900; i++) {
      await simulation.advance(1_000);
      expect(side(vehicle)).toBe(from);
      // Still driving round the square it is on, long after the road closed.
      if (i > 600) visited.add(vehicle.currentEdge.id);
    }
    expect(visited.size).toBeGreaterThanOrEqual(4);
  });
});
