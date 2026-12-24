import path from "path";
import { describe, expect, it, vi } from "vitest";
import { ScenarioRunner, type ScenarioRunReport } from "../../headless/ScenarioRunner";
import { TraversalRecorder } from "../../modules/speedprofiles/TraversalRecorder";
import { scenarioSchema } from "../../modules/scenario/types";
import { Simulation } from "../../simulation/Simulation";
import type { Edge, Route, TrafficModel } from "../../types";
import { TrafficWorld } from "../fixtures/trafficWorld";

vi.mock("../../utils/logger", async (original) => {
  const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { ...(await original<object>()), default: quiet, createLogger: () => quiet };
});

const MAP = path.join(__dirname, "..", "..", "..", "assets", "default-map", "network.geojson");

/** Drives a fleet around the demo map and compares every trip with its first ETA. */
async function etaError(trafficModel: TrafficModel, seed: number) {
  const simulation = new Simulation({
    geojsonPath: MAP,
    seed,
    config: { vehicleCount: 40, vehicleTypes: undefined, adapterURL: "", trafficModel },
  });
  try {
    const { vehicles } = simulation;
    await simulation.ready();
    const { routeManager } = vehicles;
    const trips = new Map<string, { route: Route; eta: number; since: number }>();
    const errors: number[] = [];
    let eta = 0;
    let actual = 0;
    for (let now = 1; now <= 1500; now++) {
      await simulation.advance(1000);
      for (const vehicle of vehicles.registry.getAll().values()) {
        const route = routeManager.getRoute(vehicle.id);
        const trip = trips.get(vehicle.id);
        if (trip && trip.route !== route) {
          trips.delete(vehicle.id);
          if (!vehicle.dwellUntil) continue;
          eta += trip.eta;
          actual += now - trip.since;
          errors.push(Math.abs(now - trip.since - trip.eta) / (now - trip.since));
        } else if (!trip && route && (vehicle.edgeIndex ?? -1) >= 0 && now < 750) {
          const seconds = routeManager.etaSecondsFor(vehicle) as number;
          if (seconds > 60) trips.set(vehicle.id, { route, eta: seconds, since: now });
        }
      }
    }
    const mean = errors.reduce((sum, e) => sum + e, 0) / errors.length;
    return { trips: errors.length, ratio: actual / eta, mean };
  } finally {
    await simulation.dispose();
  }
}

describe("ETAs in realistic traffic", () => {
  it("agree with the time trips really take", async () => {
    const { trips, ratio, mean } = await etaError("realistic", 1);
    expect(trips).toBeGreaterThan(25);
    expect(ratio).toBeGreaterThan(0.9);
    expect(ratio).toBeLessThan(1.15);
    expect(mean).toBeLessThan(0.15);
  }, 60_000);
});

describe("a scenario's traffic model", () => {
  const run = async (trafficModel?: TrafficModel): Promise<ScenarioRunReport> =>
    new ScenarioRunner({
      scenario: scenarioSchema.parse({
        name: "traffic",
        duration: 300,
        events: [],
        ...(trafficModel ? { trafficModel } : {}),
      }),
      geojsonPath: MAP,
      vehicles: 40,
      seed: 5,
    }).run();

  it.each(["simple", "realistic"] as const)(
    "decides how the run drives, reproducibly (%s)",
    async (model) => {
      const report = await run(model);
      expect(JSON.stringify(await run(model))).toBe(JSON.stringify(report));
      const { traffic } = report.metrics;
      expect(traffic?.model).toBe(model);
      if (model === "simple") {
        expect(traffic).toMatchObject({ stops: 0, signalDelaySeconds: 0, longestQueues: [] });
      } else {
        expect(traffic?.stops).toBeGreaterThan(10);
        expect(traffic?.signalDelaySeconds).toBeGreaterThan(10);
      }
    },
    60_000
  );

  it("must be a known one", () => {
    const parse = () =>
      scenarioSchema.parse({ name: "x", duration: 1, events: [], trafficModel: "chaotic" });
    expect(parse).toThrow(/trafficModel/);
  });
});

describe("learned speeds", () => {
  it("come from undisturbed driving only, however long the queue", () => {
    const at = Object.fromEntries(
      Array.from({ length: 13 }, (_, i) => [`p${i}`, [i * 100, 0] as [number, number]])
    );
    const names = Object.keys(at);
    const world = new TrafficWorld({
      at: { ...at, n: [600, 200], s: [600, -200] },
      ways: [
        [names, { highway: "primary" }],
        [["n", "p6", "s"], { highway: "primary" }],
      ],
      tags: { p6: { highway: "traffic_signals" } },
    });
    const learned: Array<[Edge, number]> = [];
    world.vehicles.routeManager.setTraversalRecorder(
      new TraversalRecorder((edge, kmh) => learned.push([edge, kmh]))
    );
    for (let i = 0; i < 40; i++) {
      world.add(`v${i}`, names, 5);
      world.run(6, () => expect(world.smallestGap()).toBeGreaterThan(0));
    }
    world.run(200);
    expect(world.vehicles.getTrafficStats().maxQueue).toBeGreaterThan(5);
    const free = world.edge("p0", "p1").freeFlowSpeed as number;
    expect(learned.length).toBeGreaterThan(50);
    for (const [, kmh] of learned) {
      expect(kmh).toBeGreaterThan(0.8 * free);
      expect(kmh).toBeLessThan(1.02 * free);
    }
  });
});
