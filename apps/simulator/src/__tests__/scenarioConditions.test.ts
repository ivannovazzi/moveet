import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ScenarioManager } from "../modules/scenario/ScenarioManager";
import { scenarioSchema, type Scenario } from "../modules/scenario/types";
import { ConditionManager, StartPointManager } from "../modules/conditions";
import type { VehicleManager } from "../modules/VehicleManager";
import type { IncidentManager } from "../modules/IncidentManager";
import type { SimulationController } from "../modules/SimulationController";

function scenario(events: Scenario["events"]): Scenario {
  return { name: "conditions", duration: 60, version: 1, events };
}

describe("scenario condition actions", () => {
  let conditions: ConditionManager;
  let startPoints: StartPointManager;
  let relocate: ReturnType<typeof vi.fn>;
  let addVehicle: ReturnType<typeof vi.fn>;
  let manager: ScenarioManager;
  let errors: unknown[];

  beforeEach(() => {
    vi.useFakeTimers();
    conditions = new ConditionManager();
    startPoints = new StartPointManager();
    relocate = vi.fn((id: string) => (id === "7" ? { id } : undefined));
    addVehicle = vi.fn();
    const vehicleManager = {
      conditions,
      startPoints,
      relocate,
      getVehicles: () => [],
      isRunning: () => false,
      getOptions: () => ({ updateInterval: 100 }),
      registry: { addVehicle },
    } as unknown as VehicleManager;
    manager = new ScenarioManager(
      vehicleManager,
      {} as IncidentManager,
      {} as SimulationController
    );
    errors = [];
    manager.on("scenario:error", (e) => errors.push(e));
  });

  afterEach(() => {
    try {
      manager.stop();
    } catch {
      // already idle
    }
    vi.useRealTimers();
  });

  it("validates the new actions in a scenario file", () => {
    const parsed = scenarioSchema.safeParse(
      scenario([
        {
          at: 0,
          action: {
            type: "add_condition",
            condition: { id: "rain-north", target: { fleetIds: ["north"] }, park: {} },
          },
        },
        { at: 30, action: { type: "remove_condition", id: "rain-north" } },
        {
          at: 40,
          action: { type: "relocate_vehicle", vehicleId: "7", position: [-1.3, 36.8] },
        },
      ])
    );
    expect(parsed.success).toBe(true);

    const bad = scenarioSchema.safeParse(
      scenario([{ at: 0, action: { type: "add_condition", condition: { target: {} } } } as never])
    );
    expect(bad.success).toBe(false);
  });

  it("adds and removes conditions on the timeline", () => {
    manager.loadScenario(
      scenario([
        {
          at: 0,
          action: {
            type: "add_condition",
            condition: {
              id: "tunnel",
              target: { vehicleIds: ["7"] },
              faults: { signal: { lossProbability: 1, storeAndForward: true } },
            },
          },
        },
        {
          at: 0,
          action: {
            type: "add_condition",
            condition: { id: "parked", target: { vehicleIds: ["7"] }, park: {} },
          },
        },
        { at: 10, action: { type: "remove_condition", id: "parked" } },
      ])
    );
    manager.start();
    vi.advanceTimersByTime(5_000);
    expect(conditions.list().map((c) => c.id)).toEqual(["tunnel", "parked"]);

    vi.advanceTimersByTime(5_000);
    expect(conditions.list().map((c) => c.id)).toEqual(["tunnel"]);
  });

  it("removes only the conditions it added when stopped", () => {
    conditions.add({ id: "operator", target: { all: true }, park: {} });
    manager.loadScenario(
      scenario([
        {
          at: 0,
          action: {
            type: "add_condition",
            condition: { id: "scripted", target: { all: true }, park: {} },
          },
        },
      ])
    );
    manager.start();
    vi.advanceTimersByTime(0);
    manager.stop();

    expect(conditions.list().map((c) => c.id)).toEqual(["operator"]);
  });

  it("relocates a vehicle", () => {
    manager.loadScenario(
      scenario([
        {
          at: 0,
          action: {
            type: "relocate_vehicle",
            vehicleId: "7",
            position: [-1.3, 36.8],
            heading: 90,
          },
        },
      ])
    );
    manager.start();
    vi.advanceTimersByTime(0);
    expect(relocate).toHaveBeenCalledWith("7", {
      position: [-1.3, 36.8],
      heading: 90,
      destination: undefined,
    });
  });

  it("spawns scenario vehicles at a matching start point", () => {
    startPoints.set([{ vehicleTypes: ["bus"], position: [-1.29, 36.82], heading: 180 }]);
    manager.loadScenario(
      scenario([{ at: 0, action: { type: "spawn_vehicles", count: 1, vehicleTypes: { bus: 1 } } }])
    );
    manager.start();
    vi.advanceTimersByTime(0);

    const [id, , position, type, , , heading] = addVehicle.mock.calls[0];
    expect([id, position, type, heading]).toEqual(["scenario-0", [-1.29, 36.82], "bus", 180]);
  });
});
