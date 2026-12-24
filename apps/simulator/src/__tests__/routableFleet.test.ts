import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { ScenarioRunner } from "../headless/ScenarioRunner";
import { FleetManager } from "../modules/FleetManager";
import { RoadNetwork } from "../modules/RoadNetwork";
import { RouteManager } from "../modules/RouteManager";
import { TrafficManager } from "../modules/TrafficManager";
import { VehicleRegistry } from "../modules/VehicleRegistry";
import { scenarioSchema } from "../modules/scenario/types";
import type { StartOptions, Vehicle } from "../types";
import { config } from "../utils/config";
import { mulberry32 } from "../utils/rng";

vi.mock("../utils/logger", async (original) => {
  const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { ...(await original<object>()), default: quiet, createLogger: () => quiet };
});

/** [lat, lon] by name; the letter says which part of the map a node is in. */
const AT: Record<string, [number, number]> = {
  // Two-way square with a dead-end street: the main part.
  m1: [0, 0],
  m2: [0, 0.01],
  m3: [0.01, 0.01],
  m4: [0.01, 0],
  m5: [-0.01, 0],
  // One-way triangle that m2 leads into and nothing leaves.
  sink1: [0, 0.02],
  sink2: [0, 0.03],
  sink3: [0.01, 0.025],
  // One-way road that only leads into the square.
  source: [0.02, 0],
};

function street(id: string, from: string, to: string, oneway: boolean) {
  const [a, b] = [AT[from], AT[to]].map(([lat, lon]) => [lon, lat]);
  return {
    type: "Feature",
    properties: { id, name: id, highway: "residential", ...(oneway ? { oneway: "yes" } : {}) },
    geometry: { type: "LineString", coordinates: [a, b] },
  };
}

const MAIN = [
  street("m12", "m1", "m2", false),
  street("m23", "m2", "m3", false),
  street("m34", "m3", "m4", false),
  street("m41", "m4", "m1", false),
  street("m15", "m1", "m5", false),
];
const FRAGMENTS = [
  street("into-sink", "m2", "sink1", true),
  street("s12", "sink1", "sink2", true),
  street("s23", "sink2", "sink3", true),
  street("s31", "sink3", "sink1", true),
  street("from-source", "source", "m4", true),
];

const nameOf = (coordinates: [number, number]) =>
  Object.keys(AT).find(
    (name) =>
      Math.abs(AT[name][0] - coordinates[0]) < 1e-6 && Math.abs(AT[name][1] - coordinates[1]) < 1e-6
  ) as string;
const isMain = (coordinates: [number, number]) => nameOf(coordinates).startsWith("m");

const OPTIONS = { ...config } as unknown as StartOptions;

describe("a map with parts a vehicle cannot leave", () => {
  let dir: string;
  let network: RoadNetwork;

  const load = (name: string, features: object[]) => {
    const file = path.join(dir, `${name}.geojson`);
    fs.writeFileSync(file, JSON.stringify({ type: "FeatureCollection", features }));
    return new RoadNetwork(file);
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "moveet-routable-"));
    network = load("fragments", [
      ...FRAGMENTS,
      ...MAIN,
      {
        type: "Feature",
        properties: { shop: "yes" },
        geometry: { type: "Point", coordinates: [AT.sink2[1], AT.sink2[0]] },
      },
      {
        type: "Feature",
        properties: { shop: "yes" },
        geometry: { type: "Point", coordinates: [AT.m3[1], AT.m3[0]] },
      },
    ]);
  });

  afterAll(() => fs.rmSync(dir, { recursive: true }));

  function fleetAt(position: [number, number], on = network) {
    let now = 1_000_000;
    const registry = new VehicleRegistry(on, new FleetManager(), { vehicleCount: () => 1 });
    registry.loadFromData({ car: 1 }, undefined, () => ({ position }));
    const routes = new RouteManager(on, registry, new TrafficManager(), {
      random: mulberry32(3),
      now: () => now,
      pathfindCooldownMs: 1_000,
    });
    const vehicle = registry.getAll().values().next().value as Vehicle;
    const search = vi.spyOn(on, "findRouteAsync").mockResolvedValue(null);
    const drive = async (seconds: number, eachSecond?: () => void) => {
      search.mockClear();
      for (let i = 0; i < seconds; i++) {
        now += 1_000;
        routes.updateVehicle(vehicle, 1_000, OPTIONS);
        await new Promise((resolve) => setImmediate(resolve));
        eachSecond?.();
      }
      return search.mock.calls.length;
    };
    return { vehicle, drive, registry };
  }

  it("spawns vehicles and picks destinations only where every place can be reached", () => {
    const random = mulberry32(5);
    for (let i = 0; i < 400; i++) {
      const edge = network.getRandomEdge(random);
      expect(isMain(edge.start.coordinates) && isMain(edge.end.coordinates)).toBe(true);
      expect(isMain(network.getRandomNode(random).coordinates)).toBe(true);
      expect(nameOf(network.getRandomPOINode(random)!.coordinates)).toBe("m3");
    }
  });

  it("keeps a wandering vehicle out of a part it could not leave", async () => {
    const { vehicle, drive } = fleetAt(AT.m2);
    const seen = new Set<string>();
    await drive(3_000, () => seen.add(nameOf(vehicle.currentEdge.end.coordinates)));
    expect([...seen].sort()).toEqual(["m1", "m2", "m3", "m4", "m5"]);
  });

  it("starts a vehicle placed on a junction along a road it can come back from", () => {
    const [first] = network.findNearestNode(AT.m2).connections;
    expect(isMain(first.end.coordinates)).toBe(false);
    const { registry } = fleetAt(AT.m2);
    expect(isMain(registry.pickStartEdge(AT.m2).end.coordinates)).toBe(true);
    // Unless that very road was asked for.
    expect(registry.pickStartEdge(AT.m2, first.bearing)).toBe(first);
  });

  it("lets a vehicle placed in a one-way approach drive into the main part", async () => {
    const { vehicle, drive } = fleetAt(AT.source);
    expect(nameOf(vehicle.currentEdge.start.coordinates)).toBe("source");
    await drive(600);
    expect(isMain(vehicle.currentEdge.end.coordinates)).toBe(true);
  });

  it("asks less and less often for a vehicle that cannot get out, which keeps driving", async () => {
    const { vehicle, drive } = fleetAt(AT.sink1);
    const seen = new Set<string>();
    // A search tries twice: with and without the turn rules of the current road.
    const first = await drive(100, () => seen.add(nameOf(vehicle.currentEdge.end.coordinates)));
    expect(first).toBeGreaterThan(4);
    expect(first).toBeLessThanOrEqual(16);
    await drive(1_000, () => seen.add(nameOf(vehicle.currentEdge.end.coordinates)));
    expect(await drive(1_000)).toBeLessThanOrEqual(40);
    expect([...seen].sort()).toEqual(["sink1", "sink2", "sink3"]);
  });

  it("lets a wandering vehicle leave a dead-end street again", async () => {
    const { vehicle, drive } = fleetAt(AT.m5, load("connected", MAIN));
    const seen = new Set<string>();
    await drive(1_000, () => seen.add(nameOf(vehicle.currentEdge.end.coordinates)));
    expect(seen.size).toBeGreaterThan(2);
    expect(seen).toContain("m3");
  });

  it("still asks at the usual pace on the main part", async () => {
    const { drive } = fleetAt(AT.m1);
    expect(await drive(100)).toBeGreaterThan(80);
  });

  it("treats a map without a loop as before", () => {
    const line = load("line", FRAGMENTS.slice(0, 2));
    const random = mulberry32(5);
    const starts = new Set<string>();
    for (let i = 0; i < 50; i++) starts.add(nameOf(line.getRandomEdge(random).start.coordinates));
    expect([...starts].sort()).toEqual(["m2", "sink1"]);
  });

  it("warns in the report when a large share of the fleet has no route", async () => {
    const file = path.join(dir, "fragments.geojson");
    const run = (events: object[]) =>
      new ScenarioRunner({
        scenario: scenarioSchema.parse({
          name: "stuck",
          description: "",
          version: 1,
          duration: 60,
          events,
        }),
        geojsonPath: file,
        vehicles: 4,
        seed: 1,
      }).run();
    expect((await run([])).routing.warning).toBeUndefined();

    const relocate = [0, 1].map((id) => ({
      at: 1,
      action: {
        type: "relocate_vehicle",
        vehicleId: String(id),
        position: AT.sink2,
      },
    }));
    const { routing } = await run(relocate);
    expect(routing.unroutedVehicles).toBe(2);
    expect(routing.warning).toMatch(/2 of 4 vehicles/);
  });
});
