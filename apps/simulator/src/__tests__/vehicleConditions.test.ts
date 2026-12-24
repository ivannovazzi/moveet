import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import path from "path";
import { VehicleManager } from "../modules/VehicleManager";
import { FleetManager } from "../modules/FleetManager";
import { RoadNetwork } from "../modules/RoadNetwork";
import { config } from "../utils/config";
import { calculateDistance } from "../utils/helpers";
import type { ConditionDTO, Route, VehicleDTO } from "../types";
import { OutsideNetworkError } from "../modules/conditions";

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

  /** Captures the adapter push callback the way the sync timer would call it. */
  function adapterPush(m: VehicleManager): () => VehicleDTO[] | null {
    let push: (() => VehicleDTO[] | null) | undefined;
    vi.spyOn(m.adapterSync, "startLocationUpdates").mockImplementation((_ms, _vehicles, fn) => {
      push = fn;
    });
    m.startLocationUpdates(1000);
    return () => push?.() ?? null;
  }

  /** One game-loop tick: every vehicle reports its true sample. */
  function tick(m: VehicleManager): void {
    for (const v of m.getTrueVehicles()) m.gameLoop.emit("update", v);
  }

  /** Lets pending promise callbacks run. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  afterEach(() => {
    Object.assign(config as any, saved);
    for (const v of manager.getVehicles()) manager.stopVehicleMovement(v.id);
    manager.stopLocationUpdates();
    vi.restoreAllMocks();
  });

  it("tells watchers once that a device went offline, and the adapter never", () => {
    const push = adapterPush(manager);
    const updates: VehicleDTO[] = [];
    manager.on("update", (v: VehicleDTO) => updates.push(v));
    manager.conditions.add({
      target: { vehicleIds: ["0"] },
      faults: { signal: { lossProbability: 1, storeAndForward: true } },
    });
    for (let i = 0; i < 3; i++) tick(manager);
    const ofZero = updates.filter((v) => v.id === "0");
    expect(ofZero).toHaveLength(1);
    expect(ofZero[0].faults?.active).toEqual(["signal_loss"]);
    expect(ofZero[0].timestamp).toBeDefined();
    expect((push() ?? []).map((v) => v.id)).not.toContain("0");
  });

  describe("start points", () => {
    it("places every vehicle at the configured point, snapped to the nearest node", () => {
      manager = build({ startPoints: [{ all: true, position: [45.50201, -73.56702] }] });
      const [first, ...others] = manager.registry.getAll().values();
      expect(first.position).toEqual(JUNCTION);
      // The others stand along the road from there.
      expect(others).toHaveLength(2);
      for (const { position } of others) {
        expect(calculateDistance(position, JUNCTION)).toBeLessThan(0.05);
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

    it("refuses START_POINTS outside the road network at boot", () => {
      expect(() => build({ startPoints: [{ all: true, position: [10, 10] }] })).toThrow(
        /outside the road network/
      );
    });

    it("keeps the random spawn without start points", () => {
      expect(manager.startPoints.get()).toEqual([]);
      expect(manager.startPoints.resolve("0", "car")).toBeUndefined();
    });
  });

  describe("published membership", () => {
    it("lists the vehicles a condition holds and follows spawns and fleet moves", async () => {
      const seen: ConditionDTO[][] = [];
      manager.conditions.on("conditions", (list: ConditionDTO[]) => seen.push(list));
      const fleets = (manager as unknown as { fleetManager: FleetManager }).fleetManager;
      const north = fleets.createFleet("north");

      const everyone = manager.conditions.add({ id: "all", target: { all: true }, park: {} });
      expect(everyone.vehicleIds).toEqual(["0", "1", "2"]);
      manager.conditions.add({ id: "north", target: { fleetIds: [north.id] }, park: {} });

      manager.spawnVehicle("9", "Spawned", "car");
      await settle();
      expect(seen.at(-1)?.find((c) => c.id === "all")?.vehicleIds).toEqual(["0", "1", "2", "9"]);

      fleets.assignVehicles(north.id, ["1"]);
      await settle();
      expect(seen.at(-1)?.find((c) => c.id === "north")?.vehicleIds).toEqual(["1"]);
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

    it("delivers a store-and-forward backlog once after the only condition is removed", () => {
      const push = adapterPush(manager);
      manager.conditions.add({
        id: "tunnel",
        target: { vehicleIds: ["0"] },
        faults: { signal: { lossProbability: 1, storeAndForward: true } },
      });
      tick(manager);
      tick(manager);
      expect(push()?.filter((s) => s.id === "0")).toEqual([]);

      manager.conditions.remove("tunnel");
      tick(manager);
      const flushed = push() ?? [];
      const zero = flushed.filter((s) => s.id === "0");
      expect(zero).toHaveLength(3);
      expect(zero.slice(0, 2).every((s) => s.faults?.active.includes("signal_loss"))).toBe(true);
      expect(zero[2].faults).toBeUndefined();
      expect(flushed.filter((s) => s.id === "1")).toHaveLength(1);

      // Nothing left to deliver: the fault layer disarms and the push is the
      // plain snapshot again.
      tick(manager);
      expect(manager.faults.isActive()).toBe(false);
      expect(push()).toBeNull();
    });

    it("delivers the backlog of a device that was not the one to notice the expiry", () => {
      let now = 1_700_000_000_000;
      manager.routeManager.setTimeSource(() => now);
      const push = adapterPush(manager);
      // Vehicle 2 reports last in a tick, after vehicle 0's report has already
      // pruned the expired condition.
      manager.conditions.add({
        target: { vehicleIds: ["2"] },
        faults: { signal: { lossProbability: 1, storeAndForward: true } },
        durationMs: 2000,
      });
      tick(manager);
      now += 1000;
      tick(manager);
      push();

      now += 1000;
      tick(manager);
      expect(push()?.filter((s) => s.id === "2")).toHaveLength(3);
    });

    it("pushes a snapshot for a vehicle whose condition began after its last report", () => {
      const push = adapterPush(manager);
      manager.conditions.add({
        target: { vehicleIds: ["0"] },
        faults: { clockSkew: { offsetMs: 5 } },
      });
      expect(
        push()
          ?.map((s) => s.id)
          .sort()
      ).toEqual(["0", "1", "2"]);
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
      // Out of the way of the place it is moved to.
      for (const id of ["1", "2"]) manager.relocate(id, { position: FAR_END });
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

    it("refuses a position outside the road network", () => {
      expect(() => manager.relocate("0", { position: [10, 10] })).toThrow(OutsideNetworkError);
    });

    it("clears latched device faults, so the new position is reported", () => {
      vi.spyOn(VehicleManager.prototype as any, "sendOff").mockImplementation(() => undefined);
      manager.conditions.add({
        target: { vehicleIds: ["0"] },
        faults: { frozenGps: { probability: 1, minDurationMs: 600_000, maxDurationMs: 600_000 } },
      });
      tick(manager);
      expect(manager.getVehicles().find((v) => v.id === "0")?.faults?.active).toContain(
        "frozen_gps"
      );

      const fix = manager.relocate("0", { position: FAR_END });
      expect(fix?.faults?.active ?? []).not.toContain("frozen_gps");
      expect(fix?.position).toEqual(manager.registry.get("0")?.position);
    });

    it("discards a route search that finishes after a newer relocation", async () => {
      const pending: Array<(route: Route | null) => void> = [];
      vi.spyOn(network, "findRouteAsync").mockImplementation(
        () => new Promise<Route | null>((resolve) => pending.push(resolve))
      );
      const vehicle = manager.registry.get("0")!;
      const stale: Route = {
        edges: [network.findNearestNode(JUNCTION).connections[0]],
        distance: 1,
      };

      // A start destination (findAndSetRoutes), then a random one.
      manager.relocate("0", { position: JUNCTION, destination: FAR_END });
      manager.relocate("0", { position: FAR_END });
      const placed = vehicle.currentEdge;
      pending[0](stale);
      await settle();
      expect(vehicle.currentEdge).toBe(placed);
      expect(manager.routeManager.getRoute("0")).toBeUndefined();

      // A random destination overtaken by another relocation.
      manager.relocate("0", { position: JUNCTION });
      const count = pending.length;
      manager.relocate("0", { position: FAR_END });
      pending[count - 1](stale);
      await settle();
      expect(manager.routeManager.getRoute("0")).toBeUndefined();

      // The newest search still lands.
      const fresh: Route = { edges: [vehicle.currentEdge], distance: 1 };
      pending[pending.length - 1](fresh);
      await settle();
      expect(manager.routeManager.getRoute("0")).toBe(fresh);
    });

    it("does not apply a route found for a vehicle that a reset replaced", async () => {
      const pending: Array<(route: Route | null) => void> = [];
      const search = vi
        .spyOn(network, "findRouteAsync")
        .mockImplementationOnce(() => new Promise<Route | null>((resolve) => pending.push(resolve)))
        .mockResolvedValue(null);
      const result = manager.findAndSetRoutes("0", FAR_END);
      expect(search).toHaveBeenCalledTimes(1);

      await manager.reset();
      const fresh = manager.registry.get("0")!;
      const edge = fresh.currentEdge;
      const elsewhere = network
        .findNearestNode(FAR_END)
        .connections.concat(network.findNearestNode(JUNCTION).connections)
        .find((e) => e.id !== edge.id)!;
      pending[0]({ edges: [elsewhere], distance: 1 });

      expect((await result).status).toBe("error");
      expect(fresh.currentEdge).toBe(edge);
      expect(manager.routeManager.getRoute("0")).toBeUndefined();
    });
  });

  describe("scenario spawns", () => {
    it("send a vehicle to its start point's destination", () => {
      const send = vi
        .spyOn(VehicleManager.prototype as any, "sendOff")
        .mockImplementation(() => undefined);
      manager.startPoints.set([
        { vehicleIds: ["scenario-9"], position: JUNCTION, destination: FAR_END },
      ]);
      const placed = vi.fn();

      manager.spawnVehicle("scenario-9", "SV9", "car", placed);

      const { position } = manager.registry.get("scenario-9")!;
      expect(calculateDistance(position, JUNCTION)).toBeLessThan(0.05);
      expect(send).toHaveBeenCalledWith("scenario-9", FAR_END);
      expect(placed).toHaveBeenCalledWith("scenario-9");
    });

    it("keep the plain random spawn without a start point", () => {
      const send = vi
        .spyOn(VehicleManager.prototype as any, "sendOff")
        .mockImplementation(() => undefined);
      const placed = vi.fn();

      manager.spawnVehicle("scenario-9", "SV9", "bus", placed);

      expect(manager.registry.get("scenario-9")?.type).toBe("bus");
      expect(send).not.toHaveBeenCalled();
      expect(placed).toHaveBeenCalledWith("scenario-9");
    });
  });

  it("applies boot conditions from the CONDITIONS env var", () => {
    manager = build({ conditions: [{ id: "depot", target: { vehicleIds: ["1"] }, park: {} }] });
    expect(manager.isParked("1")).toBe(true);
    expect(manager.conditions.list().map((c) => c.id)).toEqual(["depot"]);
  });
});
