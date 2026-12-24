import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "events";
import path from "path";
import { ScenarioRunner } from "../headless/ScenarioRunner";
import type { PathfindingWorkerHandle } from "../modules/PathfindingPool";
import { scenarioSchema } from "../modules/scenario/types";
import { Simulation } from "../simulation/Simulation";
import { config, type AppConfig } from "../utils/config";

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");

describe("incidents in a headless simulation", () => {
  let simulation: Simulation;

  afterEach(async () => {
    await simulation.dispose();
  });

  async function build(vehicleCount: number, config: Partial<AppConfig> = {}): Promise<Simulation> {
    simulation = new Simulation({
      geojsonPath: FIXTURE_PATH,
      seed: 5,
      config: { vehicleCount, vehicleTypes: undefined, adapterURL: "", ...config },
    });
    await simulation.ready();
    return simulation;
  }

  /** A vehicle with at least `min` edges still ahead, and those edges. */
  function routedVehicle(min: number) {
    const { registry, routeManager } = simulation.vehicles;
    for (const vehicle of registry.getAll().values()) {
      const route = routeManager.getRoute(vehicle.id);
      const ahead = route?.edges.slice((vehicle.edgeIndex ?? 0) + 1) ?? [];
      if (route && ahead.length >= min) return { vehicle, route, ahead };
    }
    throw new Error("no routed vehicle");
  }

  it("reroutes a vehicle around a closure ahead of it", async () => {
    await build(20);
    const rerouted: Array<{ vehicleId: string; incidentId: string }> = [];
    simulation.vehicles.on("vehicle:rerouted", (event) => rerouted.push(event));

    let avoided = 0;
    for (const vehicle of simulation.vehicles.registry.getAll().values()) {
      const route = simulation.vehicles.routeManager.getRoute(vehicle.id);
      const blocked = route?.edges.slice((vehicle.edgeIndex ?? 0) + 1, -1)[1];
      if (!route || !blocked) continue;
      const before = rerouted.length;
      const incident = simulation.incidents.createIncident([blocked.id], "closure", 60_000);
      await simulation.settle();
      if (rerouted.slice(before).some((e) => e.vehicleId === vehicle.id)) {
        const edges = simulation.vehicles.routeManager.getRoute(vehicle.id)!.edges;
        expect(edges.map((edge) => edge.id)).not.toContain(blocked.id);
        avoided++;
      }
      simulation.incidents.removeIncident(incident.id);
    }
    expect(avoided).toBeGreaterThan(0);
  });

  it("slows a vehicle on the affected road, and leaves a crawl on a closed one", async () => {
    await build(1);
    const { vehicle } = routedVehicle(0);
    const long = { ...vehicle.currentEdge, distance: 1_000 };
    vehicle.currentEdge = long;
    vehicle.progress = 0;
    const kmIn = async (seconds: number) => {
      const from = vehicle.progress;
      await simulation.advance(seconds * 1_000);
      return (vehicle.progress - from) * long.distance;
    };

    await kmIn(60);
    const free = await kmIn(60);
    const accident = simulation.incidents.createIncident([long.id], "accident", 3_600_000, 1);
    await kmIn(60);
    const slowed = await kmIn(60);
    simulation.incidents.removeIncident(accident.id);
    simulation.incidents.createIncident([long.id], "closure", 3_600_000);
    await kmIn(60);
    const crawl = await kmIn(60);

    expect(slowed).toBeLessThan(free * 0.5);
    expect(crawl).toBeLessThan(slowed);
    expect(crawl).toBeGreaterThan(0);
  });

  it.each(["realistic", "simple"] as const)(
    "keeps every vehicle out of closed roads (%s traffic)",
    async (trafficModel) => {
      await build(40, { trafficModel });
      const { registry, routeManager } = simulation.vehicles;
      // The roads the fleet is about to take, closed in both directions.
      const closed = new Set<string>();
      for (const vehicle of registry.getAll().values()) {
        const route = routeManager.getRoute(vehicle.id);
        const edge = route?.edges[(vehicle.edgeIndex ?? 0) + 2];
        if (!edge || closed.size >= 12) continue;
        const back = simulation.network.getOppositeEdge(edge);
        const ids = back ? [edge.id, back.id] : [edge.id];
        simulation.incidents.createIncident(ids, "closure", null);
        for (const id of ids) closed.add(id);
      }
      expect(closed.size).toBeGreaterThan(5);
      await simulation.settle();

      const vehicles = [...registry.getAll().values()];
      const before = new Map(vehicles.map((v) => [v.id, v.currentEdge.id]));
      const entered: string[] = [];
      for (let i = 0; i < 600; i++) {
        await simulation.advance(1_000);
        for (const vehicle of vehicles) {
          const now = vehicle.currentEdge.id;
          const was = before.get(vehicle.id) as string;
          if (closed.has(now) && !closed.has(was)) entered.push(`${vehicle.id} into ${now}`);
          before.set(vehicle.id, now);
        }
      }
      expect(entered).toEqual([]);
    }
  );

  it("expires in simulated time and gives the road back", async () => {
    await build(2);
    const [edge] = [...simulation.vehicles.registry.getAll().values()].map((v) => v.currentEdge);
    simulation.incidents.createIncident([edge.id], "closure", 30_000);
    expect(simulation.network.incidentSpeedFactor(edge.id)).toBeLessThan(1);

    await simulation.advance(29_000);
    expect(simulation.incidents.getActiveIncidents()).toHaveLength(1);
    await simulation.advance(1_000);
    expect(simulation.incidents.getActiveIncidents()).toHaveLength(0);
    expect(simulation.network.incidentSpeedFactor(edge.id)).toBe(1);
  });

  it("frees every road when all incidents are cleared at once", async () => {
    await build(2);
    const edge = routedVehicle(0).vehicle.currentEdge;
    simulation.incidents.createIncident([edge.id], "accident", 60_000);
    simulation.incidents.clearAll();
    expect(simulation.network.incidentSpeedFactor(edge.id)).toBe(1);
  });

  it("prices an incident on the route into the ETA", async () => {
    await build(20);
    const { vehicle, ahead } = routedVehicle(3);
    const before = simulation.vehicles.routeManager.etaSecondsFor(vehicle)!;
    // The last edge, so there is no way around it.
    simulation.incidents.createIncident([ahead[ahead.length - 1].id], "accident", 600_000, 0);
    expect(simulation.vehicles.routeManager.etaSecondsFor(vehicle)!).toBeGreaterThan(before);
  });
});

describe("routing in the scenario report", () => {
  const scenario = scenarioSchema.parse({ name: "routing", duration: 20, events: [] });

  it("counts the routes a healthy run asked for", async () => {
    const report = await new ScenarioRunner({
      scenario,
      geojsonPath: FIXTURE_PATH,
      vehicles: 5,
      seed: 1,
    }).run();
    expect(report.passed).toBe(true);
    expect(report.routing.routed).toBeGreaterThan(0);
    expect(report.routing.failed).toBe(0);
    expect(report.wallMs).toBeGreaterThan(0);
  });

  it("fails a run whose route searches fail, and says how many and why", async () => {
    // Workers that die on every fourth request they are given, then work again.
    let requests = 0;
    const flaky = () => {
      const worker = new EventEmitter();
      return Object.assign(worker, {
        terminate: async () => 0,
        postMessage: (message: { type: string; id: number }) => {
          if (message.type !== "findRoute") return;
          const bad = requests++ < 3;
          setImmediate(() =>
            bad
              ? worker.emit("error", new Error("out of memory"))
              : worker.emit("message", { type: "result", id: message.id, route: null })
          );
        },
      }) as unknown as PathfindingWorkerHandle;
    };
    const report = await new ScenarioRunner({
      scenario,
      geojsonPath: FIXTURE_PATH,
      vehicles: 1,
      seed: 1,
      createWorker: flaky,
    }).run();

    expect(report.assertions).toEqual([]);
    expect(report.eventErrors).toEqual([]);
    expect(report.passed).toBe(false);
    expect(report.routing.failed).toBe(1);
    expect(report.routing.lastError).toContain("out of memory");
    expect(report.routing.unroutedVehicles).toBe(1);
    expect(report.routing.unroutedVehicleIds).toEqual(["0"]);
  });

  it("ends the run with the reason when no worker can start", async () => {
    const run = new ScenarioRunner({
      scenario,
      geojsonPath: FIXTURE_PATH,
      vehicles: 5,
      createWorker: () => {
        throw new Error("no worker bundle");
      },
    }).run();
    await expect(run).rejects.toThrow("no worker bundle");
  });

  it("leaves the process configuration alone", async () => {
    const before = { count: config.vehicleCount, url: config.adapterURL };
    const spy = vi.fn();
    const running = new ScenarioRunner({ scenario, geojsonPath: FIXTURE_PATH, vehicles: 3 }).run();
    spy(config.vehicleCount, config.adapterURL);
    await running;
    expect(spy).toHaveBeenCalledWith(before.count, before.url);
  });
});
