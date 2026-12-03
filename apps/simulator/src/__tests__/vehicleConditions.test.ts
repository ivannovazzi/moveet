import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import path from "path";
import { VehicleManager } from "../modules/VehicleManager";
import { FleetManager } from "../modules/FleetManager";
import { RoadNetwork } from "../modules/RoadNetwork";
import { config } from "../utils/config";
import type { VehicleDTO } from "../types";

const FIXTURE_PATH = path.join(__dirname, "fixtures", "test-network.geojson");

/** A junction of the fixture network: Main Street meets Second Avenue. */
const JUNCTION: [number, number] = [45.502, -73.567];
/** The far end of Al Orouba Street. */
const FAR_END: [number, number] = [45.5032, -73.5682];

describe("vehicle conditions, start points and relocation", () => {
  let network: RoadNetwork;
  let manager: VehicleManager;
  const saved = {
    vehicleCount: config.vehicleCount,
    adapterURL: config.adapterURL,
    startPoints: config.startPoints,
    conditions: config.conditions,
  };

  function build(env: { startPoints?: unknown; conditions?: unknown } = {}): VehicleManager {
    (config as any).vehicleCount = 3;
    (config as any).adapterURL = "";
    (config as any).startPoints = env.startPoints ? JSON.stringify(env.startPoints) : "";
    (config as any).conditions = env.conditions ? JSON.stringify(env.conditions) : "";
    network = new RoadNetwork(FIXTURE_PATH);
    // No pathfinding on the tiny fixture during construction.
    const proto = VehicleManager.prototype as any;
    const original = proto.setRandomDestination;
    proto.setRandomDestination = () => {};
    try {
      return new VehicleManager(network, new FleetManager());
    } finally {
      proto.setRandomDestination = original;
    }
  }

  beforeEach(() => {
    manager = build();
  });

  afterEach(() => {
    Object.assign(config as any, saved);
    for (const v of manager.getVehicles()) manager.stopVehicleMovement(v.id);
    manager.stopLocationUpdates();
    vi.restoreAllMocks();
  });

  describe("start points", () => {
    it("places every vehicle at the configured point, snapped to the nearest node", () => {
      manager = build({ startPoints: [{ all: true, position: [45.50201, -73.56702] }] });
      for (const v of manager.registry.getAll().values()) {
        expect(v.position).toEqual(JUNCTION);
      }
    });

    it("prefers a vehicle-id entry over an all entry", () => {
      manager = build({
        startPoints: [
          { all: true, position: JUNCTION },
          { vehicleIds: ["1"], position: FAR_END },
        ],
      });
      expect(manager.registry.get("0")?.position).toEqual(JUNCTION);
      expect(manager.registry.get("1")?.currentEdge.start.coordinates).toEqual(
        network.findNearestNode(FAR_END).coordinates
      );
    });

    it("picks the road leaving the node closest to the requested heading", () => {
      const northWest = manager.registry.pickStartEdge(JUNCTION, 320);
      const northEast = manager.registry.pickStartEdge(JUNCTION, 40);
      expect(northWest.id).not.toBe(northEast.id);
      expect(northWest.bearing).toBeGreaterThan(270);
      expect(northEast.bearing).toBeLessThan(90);
    });

    it("routes a vehicle to its start destination", () => {
      const spy = vi
        .spyOn(VehicleManager.prototype as any, "sendOff")
        .mockImplementation(() => undefined);
      manager = build({
        startPoints: [{ vehicleIds: ["2"], position: JUNCTION, destination: FAR_END }],
      });
      expect(spy).toHaveBeenCalledWith("2", FAR_END);
      expect(spy).toHaveBeenCalledWith("0", undefined);
    });

    it("keeps the random spawn without start points", () => {
      expect(manager.startPoints.get()).toEqual([]);
      expect(manager.startPoints.resolve("0", "car")).toBeUndefined();
    });
  });

  describe("parking", () => {
    it("holds a parked vehicle in place and lets it move again once resumed", () => {
      const update = vi.spyOn(manager.routeManager, "updateVehicle");
      const parked = manager.conditions.add({ target: { vehicleIds: ["0"] }, park: {} });
      const before = manager.registry.get("0")!;
      const position = [...before.position];

      manager.advance(1000);
      expect(update.mock.calls.map(([v]) => v.id)).not.toContain("0");
      expect(manager.registry.get("0")!.speed).toBe(0);
      expect(manager.registry.get("0")!.position).toEqual(position);
      expect(manager.isParked("0")).toBe(true);
      expect(manager.isParked("1")).toBe(false);

      manager.conditions.remove(parked.id);
      update.mockClear();
      manager.advance(1000);
      expect(update.mock.calls.map(([v]) => v.id)).toContain("0");
    });

    it("emits stationary fixes that wander around the parked position", () => {
      manager.conditions.add({ target: { vehicleIds: ["0"] }, park: { jitterMeters: 5 } });
      const samples: VehicleDTO[] = [];
      manager.on("update", (s: VehicleDTO) => samples.push(s));
      const truth = manager.registry.get("0")!.position;

      for (let i = 0; i < 3; i++) {
        manager.gameLoop.emit("update", { ...manager.getTrueVehicles()[0], speed: 0 });
      }

      expect(samples).toHaveLength(3);
      for (const s of samples) {
        expect(s.faults?.active).toContain("gps_drift");
        expect(s.position).not.toEqual(truth);
      }
    });

    it("times a park out after durationMs", () => {
      let now = 1_700_000_000_000;
      manager.routeManager.setTimeSource(() => now);
      manager.conditions.add({ target: { vehicleIds: ["0"] }, park: {}, durationMs: 60_000 });
      expect(manager.isParked("0")).toBe(true);
      now += 60_000;
      expect(manager.isParked("0")).toBe(false);
    });
  });

  describe("adapter push with conditions armed", () => {
    it("still carries one sample for every vehicle without a profile", () => {
      manager.conditions.add({
        target: { vehicleIds: ["0"] },
        faults: { signal: { lossProbability: 1, storeAndForward: true } },
      });
      for (const v of manager.getTrueVehicles()) manager.gameLoop.emit("update", v);

      const pushed = (manager as any).drainDeviceTelemetry() as VehicleDTO[];
      expect(pushed.map((s) => s.id).sort()).toEqual(["1", "2"]);
    });
  });

  it("keeps unfaulted vehicles in the push when only one vehicle has a fault profile", () => {
    manager.faults.configure({ enabled: true, vehicles: { "0": { clockSkew: { offsetMs: 1 } } } });
    for (const v of manager.getTrueVehicles()) manager.gameLoop.emit("update", v);

    const pushed = (manager as any).drainDeviceTelemetry() as VehicleDTO[];
    expect(pushed.map((s) => s.id).sort()).toEqual(["0", "1", "2"]);
  });

  describe("relocation", () => {
    it("moves a vehicle to the snapped position and drops its route", () => {
      vi.spyOn(VehicleManager.prototype as any, "sendOff").mockImplementation(() => undefined);
      const vehicle = manager.registry.get("0")!;
      manager.routeManager.setRoute("0", { edges: [vehicle.currentEdge], distance: 1 });
      const frames: VehicleDTO[] = [];
      manager.on("update", (s: VehicleDTO) => frames.push(s));

      const fix = manager.relocate("0", { position: [45.50202, -73.56701], heading: 320 });

      expect(fix?.position).toEqual(JUNCTION);
      expect(vehicle.position).toEqual(JUNCTION);
      expect(vehicle.bearing).toBeGreaterThan(270);
      expect(vehicle.progress).toBe(0);
      expect(manager.routeManager.getRoute("0")).toBeUndefined();
      expect(manager.registry.getVehiclesOnEdge(vehicle.currentEdge.id)?.has("0")).toBe(true);
      expect(frames).toHaveLength(1);
    });

    it("returns undefined for an unknown vehicle", () => {
      expect(manager.relocate("nope", { position: JUNCTION })).toBeUndefined();
    });
  });

  it("applies boot conditions from the CONDITIONS env var", () => {
    manager = build({ conditions: [{ id: "depot", target: { vehicleIds: ["1"] }, park: {} }] });
    expect(manager.isParked("1")).toBe(true);
    expect(manager.conditions.list().map((c) => c.id)).toEqual(["depot"]);
  });
});
