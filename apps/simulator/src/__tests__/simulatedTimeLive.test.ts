import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "events";
import path from "path";
import { FleetManager } from "../modules/FleetManager";
import { IncidentManager } from "../modules/IncidentManager";
import { JobManager } from "../modules/JobManager";
import { RoadNetwork } from "../modules/RoadNetwork";
import { VehicleManager } from "../modules/VehicleManager";
import { setAmbientRng } from "../utils/rng";
import type { Edge, Route } from "../types";

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");
const INTERVAL_MS = 500;

/**
 * The live loop at different speed multipliers. The multiplier used to scale
 * only the displayed clock, so a "10x" run drove its vehicles at 1x.
 */
describe("live loop on simulated time", () => {
  let restoreRng: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-04T09:00:00Z"));
    restoreRng = setAmbientRng(11);
  });

  afterEach(() => {
    restoreRng();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Drives one car along a long straight edge for `wallMs`; returns km driven and update count. */
  async function drive(multiplier: number, wallMs: number) {
    const network = new RoadNetwork(FIXTURE_PATH);
    vi.spyOn(network, "findRouteAsync").mockResolvedValue(null);
    const manager = new VehicleManager(network, new FleetManager());
    for (const id of [...manager.registry.getAll().keys()].slice(1)) {
      manager.registry.getAll().delete(id);
    }
    const [vehicle] = manager.registry.getAll().values();
    const real = vehicle.currentEdge;
    const long: Edge = { ...real, id: "long-road", distance: 1000 };
    vehicle.currentEdge = long;
    vehicle.progress = 0;
    manager.routeManager.setRoute(vehicle.id, { edges: [long], distance: 1000 } as Route);
    vehicle.edgeIndex = 0;

    let updates = 0;
    manager.on("update", () => updates++);
    manager.clock.setSpeedMultiplier(multiplier);
    const clockStart = manager.clock.now();
    manager.startVehicleMovement(vehicle.id, INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(wallMs);
    manager.stopVehicleMovement(vehicle.id);
    return {
      km: vehicle.progress * long.distance,
      updates,
      clockMs: manager.clock.now() - clockStart,
      manager,
      network,
    };
  }

  it("moves vehicles as far at 10x in 60 s as at 1x in 600 s", async () => {
    const slow = await drive(1, 600_000);
    const fast = await drive(10, 60_000);

    expect(fast.clockMs).toBe(600_000);
    expect(slow.clockMs).toBe(600_000);
    expect(slow.km).toBeGreaterThan(1);
    expect(fast.km / slow.km).toBeGreaterThan(0.9);
    expect(fast.km / slow.km).toBeLessThan(1.1);
  });

  it("keeps one update per vehicle per wall interval whatever the multiplier", async () => {
    const slow = await drive(1, 10_000);
    const fast = await drive(10, 10_000);

    expect(slow.updates).toBe(20);
    expect(fast.updates).toBe(20);
  });

  it("holds vehicles still when the clock is paused with a zero multiplier", async () => {
    const paused = await drive(0, 10_000);

    expect(paused.clockMs).toBe(0);
    expect(paused.km).toBe(0);
  });

  it("lets no vehicle wait minutes for a route because the clock runs fast", async () => {
    const { manager, network } = await drive(1, INTERVAL_MS);
    const [vehicle] = manager.registry.getAll().values();
    manager.routeManager.dropRoute(vehicle.id);
    // A worker needs 5 ms of real time. A tick is half an hour of simulated time.
    const waits: number[] = [];
    vi.spyOn(network, "findRouteAsync").mockImplementation(async () => {
      const askedAt = manager.clock.timeline();
      await new Promise((resolve) => setTimeout(resolve, 5));
      waits.push((manager.clock.timeline() - askedAt) / 1000);
      return null;
    });
    manager.clock.setSpeedMultiplier(3600);
    manager.startVehicleMovement(vehicle.id, INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(5_000);
    manager.stopVehicleMovement(vehicle.id);
    expect(waits.length).toBeGreaterThan(10);
    expect(Math.max(...waits)).toBeLessThanOrEqual(12);
  });

  it("ends a condition and an incident on simulated time", async () => {
    const { manager } = await drive(1, INTERVAL_MS);
    const [vehicle] = manager.registry.getAll().values();
    const incidents = new IncidentManager(manager.clock, { timers: manager.timers });
    incidents.startCleanup(1_000);
    incidents.createIncident(["somewhere"], "closure", 60_000);
    manager.conditions.add({ target: { all: true }, park: {}, durationMs: 60_000 });

    manager.clock.setSpeedMultiplier(10);
    manager.startVehicleMovement(vehicle.id, INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(5_000); // 50 simulated seconds
    expect(manager.isParked(vehicle.id)).toBe(true);
    expect(incidents.getActiveIncidents()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000); // 70 simulated seconds
    expect(manager.isParked(vehicle.id)).toBe(false);
    expect(incidents.getActiveIncidents()).toHaveLength(0);
    manager.stopVehicleMovement(vehicle.id);
  });

  it("stamps analytics and heat zones on simulated time, also on the next map", async () => {
    const { manager, network } = await drive(10, 60_000);
    const now = manager.clock.timeline();
    expect(now).toBeGreaterThan(Date.now());
    const [[id]] = manager.registry.getAll();
    expect(manager.analytics.getSummary().timestamp).toBe(now);
    expect(manager.analytics.getStats(id)?.lastUpdated).toBe(now);

    const polygon = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 0],
    ];
    const stamp = () =>
      Date.parse(network.addHeatZone({ polygon, intensity: 0.5 }).properties.timestamp);
    expect(stamp()).toBe(now);
    network.swapGraphWith(new RoadNetwork(FIXTURE_PATH));
    expect(stamp()).toBe(now);
  });

  it("stamps faulted telemetry with real time while simulated time runs faster", async () => {
    const { manager } = await drive(10, 60_000);
    const [vehicle] = manager.registry.getAll().values();
    manager.faults.configure({
      enabled: true,
      default: { clockSkew: { offsetMs: 5_000 } },
    });
    const stamps: Array<number | undefined> = [];
    manager.on("update", (dto) => stamps.push(dto.timestamp));
    manager.startVehicleMovement(vehicle.id, INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(stamps).toEqual([Date.now() + 5_000]);
    manager.stopVehicleMovement(vehicle.id);
  });

  it("breaches a job's SLA on simulated time, not wall time", async () => {
    const { manager } = await drive(1, INTERVAL_MS);
    const [vehicle] = manager.registry.getAll().values();
    // No vehicle is free, so the job waits.
    const gateway = Object.assign(new EventEmitter(), {
      getTrueVehicles: () => [],
      findAndSetWaypointRoutes: vi.fn(),
      estimateTo: vi.fn(),
    });
    const jobs = new JobManager(
      gateway,
      { slaSeconds: 60, pickupDwellSeconds: 5 },
      { timers: manager.timers }
    );
    const breached = vi.fn();
    jobs.on("job:sla-breach", breached);
    await jobs.createJob({
      pickup: { lat: 45.5, lng: -73.57 },
      dropoff: { lat: 45.504, lng: -73.564 },
    });

    // Simulation stopped: simulated time stands still, so nothing is late.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(breached).not.toHaveBeenCalled();

    manager.clock.setSpeedMultiplier(10);
    manager.startVehicleMovement(vehicle.id, INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(5_000); // 50 simulated seconds
    expect(breached).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000); // 70 simulated seconds
    expect(breached).toHaveBeenCalledTimes(1);
    manager.stopVehicleMovement(vehicle.id);
    jobs.dispose();
  });
});
