import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { Simulation } from "../simulation/Simulation";
import type { Edge, Vehicle } from "../types";
import { writeMap, type Way } from "./fixtures/trafficWorld";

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

/**
 * A ladder of two-way streets, and a one-way road past it on the south side:
 * in at p0, past o1 to o4 and back at p5.
 */
const LADDER: Record<string, [number, number]> = {
  ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`p${i}`, [i * 200, 0]])),
  ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`q${i}`, [i * 200, 200]])),
  ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`r${i}`, [i * 200, 400]])),
  o1: [200, -150],
  o2: [400, -150],
  o3: [600, -150],
  o4: [800, -150],
};
const LADDER_WAYS: Way[] = [
  [["p0", "p1", "p2", "p3", "p4", "p5"]],
  [["q0", "q1", "q2", "q3", "q4", "q5"]],
  [["r0", "r1", "r2", "r3", "r4", "r5"]],
  ...[0, 1, 2, 3, 4, 5].map((i): Way => [[`p${i}`, `q${i}`, `r${i}`]]),
  [["p0", "o1", "o2", "o3", "o4", "p5"], { oneway: "yes" }],
];

describe.each(["realistic", "simple"] as const)("a closed one-way road, %s traffic", (model) => {
  let geojsonPath: string;
  let simulation: Simulation;

  beforeAll(() => {
    geojsonPath = writeMap({ at: LADDER, ways: LADDER_WAYS });
  });
  afterAll(() => fs.rmSync(path.dirname(geojsonPath), { recursive: true }));
  afterEach(() => simulation.dispose());

  const place = (name: string): [number, number] => [LADDER[name][1] * DEG, LADDER[name][0] * DEG];
  const node = (name: string) => simulation.network.findNearestNode(place(name));
  const road = (from: string, to: string) =>
    node(from).connections.find((edge) => edge.end === node(to)) as Edge;
  const fleet = () => [...simulation.vehicles.registry.getAll().values()];
  const close = () => simulation.incidents.createIncident([road("o3", "o4").id], "closure", null);
  /** On the one-way road before the closed part, where nothing leads away. */
  const trapped = (vehicle: Vehicle) =>
    [node("o1"), node("o2"), node("o3")].includes(vehicle.currentEdge.end);
  const wrongWay = (vehicle: Vehicle) => {
    const real = simulation.network.getEdge(vehicle.currentEdge.id) as Edge;
    return real.oneway && real.start !== vehicle.currentEdge.start;
  };

  async function build(vehicleCount: number): Promise<void> {
    simulation = new Simulation({
      geojsonPath,
      seed: 3,
      lockstep: true,
      config: { vehicleCount, vehicleTypes: undefined, adapterURL: "", trafficModel: model },
    });
    await simulation.ready();
  }

  it("makes a vehicle that cannot leave wait at the barrier until it opens", async () => {
    await build(1);
    const [vehicle] = fleet();
    const sent = simulation.vehicles.routeManager.findAndSetRoutes(vehicle.id, place("o2"));
    await simulation.settle();
    await sent;
    for (let i = 0; i < 600 && vehicle.currentEdge.end !== node("o2"); i++) {
      await simulation.advance(1_000);
    }
    expect(vehicle.currentEdge.end).toBe(node("o2"));

    const incident = close();
    for (let i = 0; i < 900; i++) {
      await simulation.advance(1_000);
      expect(wrongWay(vehicle)).toBe(false);
    }
    expect(vehicle.currentEdge).toBe(road("o2", "o3"));
    expect(vehicle.speed).toBeLessThan(0.5);
    if (model === "realistic") {
      expect(simulation.vehicles.routeManager.standingReason(vehicle)).toBe("closure");
    }

    simulation.incidents.removeIncident(incident.id);
    for (let i = 0; i < 90; i++) await simulation.advance(1_000);
    expect(trapped(vehicle)).toBe(false);
  });

  it("gives up a destination cut off while the way there was searched", async () => {
    await build(1);
    await simulation.settle();
    const [vehicle] = fleet();
    const { network, vehicles } = simulation;
    vi.spyOn(network, "getRandomPOINode").mockReturnValue(null);
    vi.spyOn(network, "getRandomNode").mockReturnValue(node("r5")).mockReturnValueOnce(node("o2"));
    vehicles.routeManager.setRandomDestination(vehicle.id);
    close();
    for (let i = 0; i < 3; i++) await simulation.settle();
    expect(vehicles.routeManager.getRoute(vehicle.id)?.edges.at(-1)?.end.id).toBe(node("r5").id);
  });

  it("keeps vehicles nobody sent there from driving up to the barrier", async () => {
    await build(12);
    close();
    await simulation.settle();
    const inside = new Set(fleet().filter(trapped));
    const came = new Set<string>();
    for (let i = 0; i < 1_800; i++) {
      await simulation.advance(1_000);
      for (const vehicle of fleet()) {
        expect(wrongWay(vehicle)).toBe(false);
        if (trapped(vehicle) && !inside.has(vehicle)) came.add(vehicle.id);
      }
    }
    expect([...came]).toEqual([]);
  });
});
