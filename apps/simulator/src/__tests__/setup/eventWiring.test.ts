import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";
import { wireEvents } from "../../setup/eventWiring";
import type { EventWiringContext } from "../../setup/eventWiring";
import { GeoFenceManager } from "../../modules/GeoFenceManager";

function createMockEmitter() {
  return new EventEmitter();
}

function createMockBroadcaster() {
  return {
    queueVehicleUpdate: vi.fn(),
    broadcast: vi.fn(),
    clearVehicles: vi.fn(),
  } as unknown as EventWiringContext["broadcaster"];
}

function createMockRecordingManager() {
  const emitter = createMockEmitter();
  return Object.assign(emitter, {
    captureVehicleSnapshot: vi.fn(),
    recordEvent: vi.fn(),
  }) as unknown as EventWiringContext["recordingManager"];
}

describe("wireEvents", () => {
  let network: EventEmitter;
  let vehicleManager: EventEmitter;
  let fleetManager: EventEmitter;
  let incidentManager: EventEmitter;
  let simulationController: EventEmitter;
  let broadcaster: ReturnType<typeof createMockBroadcaster>;
  let recordingManager: ReturnType<typeof createMockRecordingManager>;
  let geoFenceManager: GeoFenceManager;
  let scenarioManager: EventEmitter;
  let scenarioRuns: { save: ReturnType<typeof vi.fn> };
  let weatherManager: EventEmitter;
  let getEtaUpdates: ReturnType<typeof vi.fn>;
  let signalChanges: ReturnType<typeof vi.fn>;
  let roadChanges: ReturnType<typeof vi.fn>;
  let hideRoads: ReturnType<typeof vi.fn>;
  let result: ReturnType<typeof wireEvents>;

  beforeEach(() => {
    signalChanges = vi.fn().mockReturnValue([]);
    roadChanges = vi.fn().mockReturnValue(null);
    hideRoads = vi.fn();
    network = createMockEmitter();
    vehicleManager = createMockEmitter();
    fleetManager = createMockEmitter();
    incidentManager = createMockEmitter();
    simulationController = createMockEmitter();
    broadcaster = createMockBroadcaster();
    recordingManager = createMockRecordingManager();
    geoFenceManager = new GeoFenceManager();
    scenarioManager = createMockEmitter();
    scenarioRuns = { save: vi.fn() };
    weatherManager = createMockEmitter();
    getEtaUpdates = vi.fn().mockReturnValue([]);

    const ctx: EventWiringContext = {
      network: network as unknown as EventWiringContext["network"],
      vehicleManager: Object.assign(vehicleManager, {
        roadState: {
          activate: vi.fn(),
          changes: roadChanges,
          forgetHeatZones: vi.fn(),
          hide: hideRoads,
        },
        getEtaUpdates,
        trafficFlow: { signalChanges },
        faults: createMockEmitter(),
        conditions: createMockEmitter(),
      }) as unknown as EventWiringContext["vehicleManager"],
      fleetManager: fleetManager as unknown as EventWiringContext["fleetManager"],
      jobManager: Object.assign(createMockEmitter(), {
        reset: vi.fn(),
      }) as unknown as EventWiringContext["jobManager"],
      incidentManager: incidentManager as unknown as EventWiringContext["incidentManager"],
      recordingManager: recordingManager as unknown as EventWiringContext["recordingManager"],
      simulationController:
        simulationController as unknown as EventWiringContext["simulationController"],
      broadcaster,
      geoFenceManager,
      scenarioManager: scenarioManager as unknown as EventWiringContext["scenarioManager"],
      scenarioRuns: scenarioRuns as unknown as EventWiringContext["scenarioRuns"],
      generationManager: createMockEmitter() as unknown as EventWiringContext["generationManager"],
      weatherManager: weatherManager as unknown as EventWiringContext["weatherManager"],
    };

    result = wireEvents(ctx);
  });

  afterEach(() => {
    clearInterval(result.trafficBroadcastInterval);
    clearInterval(result.signalBroadcastInterval);
    clearInterval(result.analyticsBroadcastInterval);
    clearInterval(result.recordingBatchInterval);
  });

  it("broadcasts the geofences whenever they change", () => {
    const zone = {
      id: "z1",
      name: "Depot",
      type: "monitoring",
      polygon: [],
      active: true,
    } as const;
    geoFenceManager.addZone({ ...zone, polygon: [] });
    expect(broadcaster.broadcast).toHaveBeenCalledWith("geofences", [zone]);
    geoFenceManager.clear();
    expect(broadcaster.broadcast).toHaveBeenLastCalledWith("geofences", []);
  });

  // ─── Weather → repriced ETAs ────────────────────────────────────────

  describe("weather changes", () => {
    const WEATHER = { condition: "rain", speedFactor: 0.85, source: "live", observedAt: null };

    it("broadcasts and records the weather state", () => {
      weatherManager.emit("weather:changed", WEATHER);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("weather", WEATHER);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("weather", WEATHER);
    });

    it("pushes every routed vehicle's repriced ETA, without resending routes", () => {
      const updates = [
        {
          vehicleId: "v1",
          eta: 900,
          etaBreakdown: {
            drivingSeconds: 800,
            nodeDelaySeconds: 60,
            turnSeconds: 40,
            weatherFactor: 0.85,
            learnedDistanceShare: 0,
          },
        },
      ];
      getEtaUpdates.mockReturnValue(updates);

      weatherManager.emit("weather:changed", WEATHER);

      expect(broadcaster.broadcast).toHaveBeenCalledWith("eta", updates);
      // The routes did not change, so nothing goes out on the direction channel.
      expect(broadcaster.broadcast).not.toHaveBeenCalledWith("direction", expect.anything());
    });

    it("sends nothing when no vehicle has a route", () => {
      getEtaUpdates.mockReturnValue([]);
      weatherManager.emit("weather:changed", WEATHER);
      expect(broadcaster.broadcast).not.toHaveBeenCalledWith("eta", expect.anything());
    });
  });

  it("should return a traffic broadcast interval", () => {
    expect(result.trafficBroadcastInterval).toBeDefined();
  });

  it("broadcasts the roads whose traffic changed, and nothing when none did", async () => {
    const changes = { seq: 3, roads: [[0, 0, 4, 2]] };
    roadChanges.mockReturnValueOnce(changes);
    await vi.waitFor(() => expect(roadChanges.mock.calls.length).toBeGreaterThan(1), 5000);
    const sent = vi.mocked(broadcaster.broadcast).mock.calls.filter(([type]) => type === "traffic");
    expect(sent).toEqual([["traffic", changes]]);
  });

  it("takes the live traffic off the map for a replay, at once, and puts it back after", () => {
    const restart = { seq: 5, roads: [] };
    roadChanges.mockReturnValueOnce(restart);
    simulationController.emit("replay:status", { mode: "replay" });
    expect(hideRoads).toHaveBeenLastCalledWith(true);
    expect(broadcaster.broadcast).toHaveBeenCalledWith("traffic", restart);
    simulationController.emit("replay:status", { mode: "live" });
    expect(hideRoads).toHaveBeenLastCalledWith(false);
  });

  it("broadcasts the signals that changed, and nothing when none did", async () => {
    signalChanges.mockReturnValueOnce([["s1", "GR"]]);
    await vi.waitFor(() => expect(signalChanges.mock.calls.length).toBeGreaterThan(1), 5000);
    const sent = vi.mocked(broadcaster.broadcast).mock.calls.filter(([type]) => type === "signals");
    expect(sent).toEqual([["signals", [["s1", "GR"]]]]);
    // What was sent is remembered from one round to the next.
    expect(signalChanges.mock.calls[1][0]).toBe(signalChanges.mock.calls[0][0]);
  });

  // ─── Vehicle events ─────────────────────────────────────────────────

  describe("vehicle update events", () => {
    it("should queue vehicle updates to broadcaster", () => {
      const data = { id: "v1", position: [0, 0] };
      vehicleManager.emit("update", data);
      expect(broadcaster.queueVehicleUpdate).toHaveBeenCalledWith(data);
    });

    it("should not capture per-vehicle synchronously on update (batched)", () => {
      const data = { id: "v1", position: [0, 0] };
      vehicleManager.emit("update", data);
      // Capture is deferred to the batch flush, not invoked once per vehicle.
      expect(recordingManager.captureVehicleSnapshot).not.toHaveBeenCalled();
    });

    it("should capture batched vehicle snapshots once per flush, not once per vehicle", () => {
      const v1 = { id: "v1", position: [0, 0] };
      const v2 = { id: "v2", position: [1, 1] };
      const v3 = { id: "v3", position: [2, 2] };
      vehicleManager.emit("update", v1);
      vehicleManager.emit("update", v2);
      vehicleManager.emit("update", v3);

      // Drain the accumulated batch (same code path the periodic interval runs).
      result.flushRecordingBatch();

      // Three updates → exactly one batched capture call carrying all three DTOs
      // in emit order (not three separate single-vehicle calls).
      expect(recordingManager.captureVehicleSnapshot).toHaveBeenCalledTimes(1);
      expect(recordingManager.captureVehicleSnapshot).toHaveBeenCalledWith([v1, v2, v3]);
    });

    it("should not call capture again when the batch is empty", () => {
      result.flushRecordingBatch();
      expect(recordingManager.captureVehicleSnapshot).not.toHaveBeenCalled();
    });
  });

  describe("vehicle direction events", () => {
    it("should broadcast direction events", () => {
      const data = { vehicleId: "v1", route: {} };
      vehicleManager.emit("direction", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("direction", data);
    });

    it("should record direction events", () => {
      const data = { vehicleId: "v1", route: {} };
      vehicleManager.emit("direction", data);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("direction", data);
    });
  });

  describe("vehicle waypoint events", () => {
    it("should broadcast waypoint:reached events", () => {
      const data = { vehicleId: "v1", waypointIndex: 0 };
      vehicleManager.emit("waypoint:reached", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("waypoint:reached", data);
    });

    it("should record waypoint events", () => {
      const data = { vehicleId: "v1", waypointIndex: 0 };
      vehicleManager.emit("waypoint:reached", data);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("waypoint", data);
    });
  });

  describe("vehicle route:completed events", () => {
    it("should broadcast route:completed events", () => {
      const data = { vehicleId: "v1" };
      vehicleManager.emit("route:completed", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("route:completed", data);
    });

    it("should record route:completed events", () => {
      const data = { vehicleId: "v1" };
      vehicleManager.emit("route:completed", data);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("route:completed", data);
    });
  });

  describe("vehicle options events", () => {
    it("should broadcast options events", () => {
      const data = { minSpeed: 20 };
      vehicleManager.emit("options", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("options", data);
    });

    it("should broadcast the condition set when it changes", () => {
      const data = [{ id: "c1", target: { all: true }, park: {}, state: "active" }];
      (vehicleManager as unknown as { conditions: EventEmitter }).conditions.emit(
        "conditions",
        data
      );
      expect(broadcaster.broadcast).toHaveBeenCalledWith("conditions", data);
    });
  });

  describe("vehicle:rerouted events", () => {
    it("should broadcast vehicle:rerouted events", () => {
      const data = { vehicleId: "v1" };
      vehicleManager.emit("vehicle:rerouted", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("vehicle:rerouted", data);
    });

    it("should record vehicle:rerouted events", () => {
      const data = { vehicleId: "v1" };
      vehicleManager.emit("vehicle:rerouted", data);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("vehicle:rerouted", data);
    });
  });

  // ─── Network events ─────────────────────────────────────────────────

  describe("network heatzone events", () => {
    it("should broadcast heatzones events", () => {
      const data = [{ id: "hz1" }];
      network.emit("heatzones", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("heatzones", data);
    });

    it("should record heatzone events", () => {
      const data = [{ id: "hz1" }];
      network.emit("heatzones", data);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("heatzone", data);
    });
  });

  // ─── Simulation controller events ───────────────────────────────────

  describe("simulation controller events", () => {
    it("should broadcast status updates", () => {
      const data = { running: true, ready: true };
      simulationController.emit("updateStatus", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("status", data);
    });

    it("should broadcast reset events", () => {
      const data = { vehicles: [], directions: [] };
      simulationController.emit("reset", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("reset", data);
    });

    it("should clear the broadcaster's vehicles on reset", () => {
      simulationController.emit("reset", { vehicles: [], directions: [] });
      expect(broadcaster.clearVehicles).toHaveBeenCalled();
    });

    it("should broadcast clock events", () => {
      const data = { currentTime: "2026-01-01", hour: 12 };
      simulationController.emit("clock", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("clock", data);
    });
  });

  // ─── Fleet events ──────────────────────────────────────────────────

  describe("fleet events", () => {
    it("should broadcast fleet:created events", () => {
      const data = { id: "f1", name: "Fleet A" };
      fleetManager.emit("fleet:created", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("fleet:created", data);
    });

    it("should broadcast fleet:deleted events", () => {
      const data = { id: "f1" };
      fleetManager.emit("fleet:deleted", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("fleet:deleted", data);
    });

    it("should broadcast fleet:assigned events", () => {
      const data = { id: "f1", vehicleIds: ["v1"] };
      fleetManager.emit("fleet:assigned", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("fleet:assigned", data);
    });
  });

  // ─── Incident events ──────────────────────────────────────────────

  describe("incident events", () => {
    it("should broadcast incident:created events", () => {
      const data = { id: "inc1", type: "accident" };
      incidentManager.emit("incident:created", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("incident:created", data);
    });

    it("should record incident:created events with action", () => {
      const data = { id: "inc1", type: "accident" };
      incidentManager.emit("incident:created", data);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("incident", {
        action: "created",
        ...data,
      });
    });

    it("should broadcast incident:cleared events", () => {
      const data = { id: "inc1" };
      incidentManager.emit("incident:cleared", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("incident:cleared", data);
    });

    it("should record incident:cleared events with action", () => {
      const data = { id: "inc1" };
      incidentManager.emit("incident:cleared", data);
      expect(recordingManager.recordEvent).toHaveBeenCalledWith("incident", {
        action: "cleared",
        ...data,
      });
    });
  });

  // ─── Replay events ────────────────────────────────────────────────

  describe("geofence events", () => {
    const fence = {
      id: "f1",
      name: "Zone 1",
      type: "monitoring" as const,
      // [lng, lat] ring around [0, 0]
      polygon: [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ] as [number, number][],
      active: true,
    };

    function vehicleAt(lat: number, lng: number) {
      return {
        id: "v1",
        name: "Vehicle v1",
        type: "car",
        position: [lat, lng] as [number, number],
        speed: 10,
        heading: 0,
      };
    }

    it("forgets who was where when a reset replaces the vehicles", () => {
      const forget = vi.spyOn(geoFenceManager, "forgetVehicles");
      simulationController.emit("reset", { vehicles: [], directions: [] });
      expect(forget).toHaveBeenCalledTimes(1);
    });

    it("should broadcast and record geofence enter/exit crossings", () => {
      geoFenceManager.addZone(fence);

      geoFenceManager.checkVehicles([vehicleAt(0, 0)] as unknown as Parameters<
        GeoFenceManager["checkVehicles"]
      >[0]);
      geoFenceManager.checkVehicles([vehicleAt(10, 10)] as unknown as Parameters<
        GeoFenceManager["checkVehicles"]
      >[0]);

      const broadcast = (broadcaster.broadcast as unknown as ReturnType<typeof vi.fn>).mock.calls
        .filter(([channel]) => channel === "geofence:event")
        .map(([, payload]) => payload as { event: string });
      expect(broadcast.map((e) => e.event)).toEqual(["enter", "exit"]);

      const recorded = (
        recordingManager.recordEvent as unknown as ReturnType<typeof vi.fn>
      ).mock.calls
        .filter(([type]) => type === "geofence")
        .map(([, payload]) => payload as { event: string });
      expect(recorded.map((e) => e.event)).toEqual(["enter", "exit"]);
      // The recorded payload is the live payload, unmodified.
      expect(recorded).toEqual(broadcast);
    });
  });

  describe("replay events", () => {
    it("should broadcast replay vehicle events as batch", () => {
      const data = { vehicles: [{ id: "v1" }, { id: "v2" }] };
      simulationController.emit("replayVehicle", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("vehicles", data.vehicles);
    });

    it("should not broadcast replay vehicle events without vehicles array", () => {
      simulationController.emit("replayVehicle", {});
      expect(broadcaster.broadcast).not.toHaveBeenCalledWith("vehicles", expect.anything());
    });

    it("should broadcast replay direction events", () => {
      const data = { vehicleId: "v1" };
      simulationController.emit("replayDirection", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("direction", data);
    });

    it("should broadcast replay incident:created events", () => {
      const data = { id: "inc1" };
      simulationController.emit("replayIncident:created", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("incident:created", data);
    });

    it("should broadcast replay incident:cleared events", () => {
      const data = { id: "inc1" };
      simulationController.emit("replayIncident:cleared", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("incident:cleared", data);
    });

    it("should broadcast replay geofence:event events on the live channel", () => {
      const data = {
        type: "geofence:event",
        fenceId: "f1",
        fenceName: "Zone 1",
        vehicleId: "v1",
        vehicleName: "Vehicle v1",
        event: "enter",
        timestamp: new Date().toISOString(),
      };
      simulationController.emit("replayGeofence:event", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("geofence:event", data);
    });

    it("should broadcast replay heatzones events", () => {
      const data = [{ id: "hz1" }];
      simulationController.emit("replayHeatzones", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("heatzones", data);
    });

    it("should broadcast replay waypoint:reached events", () => {
      const data = { vehicleId: "v1" };
      simulationController.emit("replayWaypoint:reached", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("waypoint:reached", data);
    });

    it("should broadcast replay route:completed events", () => {
      const data = { vehicleId: "v1" };
      simulationController.emit("replayRoute:completed", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("route:completed", data);
    });

    it("should broadcast replay vehicle:rerouted events", () => {
      const data = { vehicleId: "v1" };
      simulationController.emit("replayVehicle:rerouted", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("vehicle:rerouted", data);
    });

    it("should broadcast replay status events", () => {
      const data = { mode: "replay", progress: 0.5 };
      simulationController.emit("replay:status", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("replay:status", data);
    });
  });

  // ─── Scenario events ──────────────────────────────────────────────

  describe("scenario events", () => {
    it("should broadcast scenario:started events", () => {
      const data = { name: "test", eventCount: 3 };
      scenarioManager.emit("scenario:started", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("scenario:started", data);
    });

    it("should broadcast scenario:event events", () => {
      const data = { index: 0, at: 5, action: { type: "spawn_vehicles" } };
      scenarioManager.emit("scenario:event", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("scenario:event", data);
    });

    it("should broadcast scenario:paused events", () => {
      const data = { elapsed: 5000, nextEventIndex: 1 };
      scenarioManager.emit("scenario:paused", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("scenario:paused", data);
    });

    it("should broadcast scenario:resumed events", () => {
      const data = { elapsed: 5000, nextEventIndex: 1 };
      scenarioManager.emit("scenario:resumed", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("scenario:resumed", data);
    });

    it("should broadcast scenario:completed events", () => {
      const data = { name: "test", eventsExecuted: 3, elapsed: 60 };
      scenarioManager.emit("scenario:completed", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("scenario:completed", data);
    });

    it("should broadcast scenario:stopped events", () => {
      const data = { name: "test", eventsExecuted: 2 };
      scenarioManager.emit("scenario:stopped", data);
      expect(broadcaster.broadcast).toHaveBeenCalledWith("scenario:stopped", data);
    });

    it("should store a finished run, and survive a store that fails", () => {
      const run = { id: "r1" };
      scenarioManager.emit("scenario:run", run);
      expect(scenarioRuns.save).toHaveBeenCalledWith(run);

      scenarioRuns.save.mockImplementationOnce(() => {
        throw new Error("disk full");
      });
      expect(() => scenarioManager.emit("scenario:run", run)).not.toThrow();
    });

    it("should broadcast failed scenario actions in the shape of the other events", () => {
      scenarioManager.emit("scenario:event-error", {
        index: 2,
        at: 30,
        action: "dispatch",
        error: "Vehicle x not found",
      });
      expect(broadcaster.broadcast).toHaveBeenCalledWith("scenario:event-error", {
        index: 2,
        at: 30,
        action: { type: "dispatch" },
        error: "Vehicle x not found",
      });
    });
  });
});
