import { describe, it, expect, vi, beforeEach } from "vitest";
import { AnalyticsAccumulator } from "../../modules/AnalyticsAccumulator";
import type { Edge, Vehicle } from "../../types";

function createMockRegistry() {
  const vehicles = new Map<string, Vehicle>();
  return {
    get: vi.fn((id: string) => vehicles.get(id)),
    has: vi.fn((id: string) => vehicles.has(id)),
    getAll: vi.fn(() => vehicles),
    _set: (id: string, v: Vehicle) => vehicles.set(id, v),
    _delete: (id: string) => vehicles.delete(id),
  };
}

function createMockFleetManager() {
  const fleets: { id: string; vehicleIds: string[] }[] = [];
  return {
    getFleets: vi.fn(() => fleets),
    _addFleet: (id: string, vehicleIds: string[]) => fleets.push({ id, vehicleIds }),
  };
}

const ROAD = { id: "road", distance: 1 } as Edge;

function makeVehicle(overrides: Partial<Vehicle> = {}): Vehicle {
  return {
    id: "v1",
    name: "Car 1",
    position: [-1.3, 36.8] as [number, number],
    speed: 40,
    heading: 90,
    status: "moving",
    routeIndex: 0,
    route: [],
    currentEdge: ROAD,
    progress: 0,
    ...overrides,
  } as Vehicle;
}

describe("AnalyticsAccumulator", () => {
  let accumulator: AnalyticsAccumulator;
  let registry: ReturnType<typeof createMockRegistry>;
  let fleetManager: ReturnType<typeof createMockFleetManager>;

  beforeEach(() => {
    registry = createMockRegistry();
    fleetManager = createMockFleetManager();
    accumulator = new AnalyticsAccumulator(registry as any, fleetManager as any);
  });

  /** One second further along the road, at the speed the vehicle reports. */
  const drive = (vehicle: Vehicle) => {
    accumulator.updateVehicleStats(vehicle, 1000);
    vehicle.progress += vehicle.speed / 3600;
    accumulator.updateVehicleStats(vehicle, 1000);
  };

  it("stamps the summary and the vehicles with the clock it is given", () => {
    let now = 1000;
    const vehicle = makeVehicle();
    accumulator = new AnalyticsAccumulator(
      registry as any,
      fleetManager as any,
      undefined,
      () => now
    );
    accumulator.onWaypointReached(vehicle.id);
    expect(accumulator.getStats(vehicle.id)?.lastUpdated).toBe(1000);

    now = 2000;
    accumulator.updateVehicleStats(vehicle, 1000);
    expect(accumulator.getStats(vehicle.id)?.lastUpdated).toBe(2000);
    expect(accumulator.getSummary().timestamp).toBe(2000);
  });

  describe("updateVehicleStats", () => {
    it("should accumulate active time and distance for moving vehicles", () => {
      const vehicle = makeVehicle({ id: "v1", speed: 60 });
      // 60 km/h for 1000ms = 60/3600 * 1 = 0.01667 km
      drive(vehicle);

      const stats = accumulator.getStats("v1");
      expect(stats).toBeDefined();
      expect(stats!.activeTime).toBeCloseTo(2, 1);
      expect(stats!.distanceTraveled).toBeCloseTo(60 / 3600, 6);
      expect(stats!.actualDistance).toBeCloseTo(60 / 3600, 6);
      expect(stats!.avgSpeed).toBe(60);
      expect(stats!.idleTime).toBe(0);
    });

    it("should accumulate idle time for stationary vehicles", () => {
      const vehicle = makeVehicle({ id: "v1", speed: 0 });
      accumulator.updateVehicleStats(vehicle, 2000);

      const stats = accumulator.getStats("v1");
      expect(stats!.idleTime).toBeCloseTo(2, 1);
      expect(stats!.activeTime).toBe(0);
      expect(stats!.distanceTraveled).toBe(0);
    });

    it("counts a vehicle held at a stop as idle, whatever speed it still reports", () => {
      const vehicle = makeVehicle({ id: "v1", speed: 60 });
      drive(vehicle);
      const before = { ...accumulator.getStats("v1")! };

      vehicle.speed = 5;
      vehicle.dwellUntil = 60_000;
      for (let i = 0; i < 30; i++) accumulator.updateVehicleStats(vehicle, 1000);

      const stats = accumulator.getStats("v1")!;
      expect(stats.distanceTraveled).toBe(before.distanceTraveled);
      expect(stats.actualDistance).toBe(before.actualDistance);
      expect(stats.activeTime).toBe(before.activeTime);
      expect(stats.avgSpeed).toBe(before.avgSpeed);
      expect(stats.idleTime).toBeCloseTo(before.idleTime + 30, 6);
    });

    it("does not count a relocation as driving", () => {
      const vehicle = makeVehicle({ id: "v1", speed: 40 });
      accumulator.updateVehicleStats(vehicle, 1000);
      vehicle.progress = 0.9;
      accumulator.updateVehicleStats(vehicle, 1000);

      expect(accumulator.getStats("v1")!.distanceTraveled).toBe(0);
    });

    it("should compute rolling average speed", () => {
      const vehicle = makeVehicle({ id: "v1", speed: 40 });
      accumulator.updateVehicleStats(vehicle, 1000);

      vehicle.speed = 80;
      accumulator.updateVehicleStats(vehicle, 1000);

      const stats = accumulator.getStats("v1");
      // (40 + 80) / 2 = 60
      expect(stats!.avgSpeed).toBe(60);
    });
  });

  describe("onWaypointReached", () => {
    it("should increment waypoint counter", () => {
      accumulator.onWaypointReached("v1");
      accumulator.onWaypointReached("v1");

      const stats = accumulator.getStats("v1");
      expect(stats!.waypointsReached).toBe(2);
    });
  });

  describe("onDirectionSet", () => {
    it("should set optimal distance and reset actual distance", () => {
      const vehicle = makeVehicle({ id: "v1", speed: 60 });
      accumulator.updateVehicleStats(vehicle, 1000);

      accumulator.onDirectionSet("v1", 5.0, { freeFlowSeconds: 300 });

      const stats = accumulator.getStats("v1");
      expect(stats!.optimalDistance).toBe(5.0);
      expect(stats!.actualDistance).toBe(0);
    });
  });

  describe("getFleetStats", () => {
    it("should aggregate stats for fleet vehicles", () => {
      fleetManager._addFleet("fleet-1", ["v1", "v2"]);

      const v1 = makeVehicle({ id: "v1", speed: 60 });
      const v2 = makeVehicle({ id: "v2", speed: 40 });
      registry._set("v1", v1);
      registry._set("v2", v2);

      drive(v1);
      drive(v2);

      const fleetStats = accumulator.getFleetStats("fleet-1");
      expect(fleetStats.fleetId).toBe("fleet-1");
      expect(fleetStats.vehicleCount).toBe(2);
      expect(fleetStats.activeCount).toBe(2);
      expect(fleetStats.totalDistance).toBeGreaterThan(0);
      expect(fleetStats.avgSpeed).toBe(50); // (60+40)/2
    });

    it("should handle fleet with no tracked vehicles", () => {
      fleetManager._addFleet("fleet-empty", ["v99"]);
      const fleetStats = accumulator.getFleetStats("fleet-empty");
      expect(fleetStats.vehicleCount).toBe(1);
      expect(fleetStats.totalDistance).toBe(0);
      expect(fleetStats.avgSpeed).toBe(0);
    });

    it("measures the efficiency of finished trips only", () => {
      fleetManager._addFleet("fleet-1", ["v1"]);
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      registry._set("v1", v1);
      const seconds = (s: number, speed = 60) => {
        v1.speed = speed;
        v1.progress += (speed * s) / 3600;
        accumulator.updateVehicleStats(v1, s * 1000);
      };
      const efficiency = () => accumulator.getFleetStats("fleet-1").routeEfficiency;
      seconds(0);

      // Halfway through the first trip there is nothing to say yet.
      accumulator.onDirectionSet("v1", 1, { freeFlowSeconds: 80 });
      seconds(40);
      expect(efficiency()).toBeNull();

      // A closed road: the detour counts against the way first planned.
      accumulator.onDirectionSet("v1", 1, { freeFlowSeconds: 60, sameTrip: true });
      seconds(50);
      accumulator.onTripFinished("v1");
      seconds(10);
      expect(efficiency()).toBeCloseTo(0.8, 6);

      // The next trip changes nothing until it is finished.
      accumulator.onDirectionSet("v1", 1, { freeFlowSeconds: 100 });
      seconds(100);
      expect(efficiency()).toBeCloseTo(0.8, 6);
      accumulator.onTripFinished("v1");
      seconds(0);
      expect(efficiency()).toBeCloseTo(0.9, 6);
    });

    it("does not count a trip that was given up for another", () => {
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      registry._set("v1", v1);
      accumulator.updateVehicleStats(v1, 60_000);
      accumulator.onDirectionSet("v1", 0.1, { freeFlowSeconds: 1 });
      v1.progress = 0.3;
      accumulator.updateVehicleStats(v1, 60_000);
      accumulator.onDirectionSet("v1", 0.2, { freeFlowSeconds: 60 });
      v1.progress = 0.5;
      accumulator.onTripFinished("v1");
      accumulator.updateVehicleStats(v1, 60_000);
      expect(accumulator.getSummary().avgRouteEfficiency).toBeCloseTo(1, 6);
    });
  });

  describe("getSummary", () => {
    it("should return global analytics summary", () => {
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      const v2 = makeVehicle({ id: "v2", speed: 0 });
      registry._set("v1", v1);
      registry._set("v2", v2);

      drive(v1);
      drive(v2);

      const summary = accumulator.getSummary();
      expect(summary.totalVehicles).toBe(2);
      expect(summary.activeVehicles).toBe(1); // only v1 is moving
      expect(summary.totalDistanceTraveled).toBeGreaterThan(0);
      expect(summary.avgSpeed).toBe(60);
      expect(summary.totalIdleTime).toBeGreaterThan(0);
      expect(summary.timestamp).toBeGreaterThan(0);
    });

    it("should return defaults when no stats exist", () => {
      const summary = accumulator.getSummary();
      expect(summary.totalVehicles).toBe(0);
      expect(summary.activeVehicles).toBe(0);
      expect(summary.avgRouteEfficiency).toBeNull();
      expect(summary.currentSpeed).toBe(0);
    });

    it("gives the speed of now next to the average since the start", () => {
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      const queueing = makeVehicle({ id: "v2", speed: 0 });
      const atStop = makeVehicle({ id: "v3", speed: 5, dwellUntil: 60_000 });
      for (const v of [v1, queueing, atStop]) registry._set(v.id, v);
      accumulator = new AnalyticsAccumulator(registry as any, fleetManager as any, () => true);
      drive(v1);
      v1.speed = 20;

      const summary = accumulator.getSummary();
      expect(summary.avgSpeed).toBe(60);
      // 20 and 0: a queue holds it up, a stop is not on the way.
      expect(summary.currentSpeed).toBe(10);
    });
  });

  describe("getSnapshot", () => {
    it("should return summary and per-fleet breakdowns", () => {
      fleetManager._addFleet("fleet-1", ["v1"]);
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      registry._set("v1", v1);
      accumulator.updateVehicleStats(v1, 1000);

      const snapshot = accumulator.getSnapshot();
      expect(snapshot.summary).toBeDefined();
      expect(snapshot.fleets).toHaveLength(1);
      expect(snapshot.fleets[0].fleetId).toBe("fleet-1");
    });
  });

  describe("removeVehicle / pruning retired ids", () => {
    it("removeVehicle drops all per-id state for one vehicle", () => {
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      registry._set("v1", v1);
      accumulator.updateVehicleStats(v1, 1000);
      expect(accumulator.getStats("v1")).toBeDefined();

      accumulator.removeVehicle("v1");
      expect(accumulator.getStats("v1")).toBeUndefined();
    });

    it("getSnapshot prunes stats for ids no longer in the registry", () => {
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      const v2 = makeVehicle({ id: "v2", speed: 30 });
      registry._set("v1", v1);
      registry._set("v2", v2);
      accumulator.updateVehicleStats(v1, 1000);
      accumulator.updateVehicleStats(v2, 1000);
      expect(accumulator.getAllStats().size).toBe(2);

      // v2 retires from the registry but its analytics linger until the next snapshot.
      registry._delete("v2");
      accumulator.getSnapshot();

      expect(accumulator.getStats("v2")).toBeUndefined();
      expect(accumulator.getStats("v1")).toBeDefined();
      expect(accumulator.getAllStats().size).toBe(1);
    });
  });

  describe("resetStats", () => {
    it("should clear all accumulated data", () => {
      const v1 = makeVehicle({ id: "v1", speed: 60 });
      accumulator.updateVehicleStats(v1, 1000);
      expect(accumulator.getStats("v1")).toBeDefined();

      accumulator.resetStats();
      expect(accumulator.getStats("v1")).toBeUndefined();
      expect(accumulator.getAllStats().size).toBe(0);
    });
  });
});
