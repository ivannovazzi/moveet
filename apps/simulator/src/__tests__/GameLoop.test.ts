import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { GameLoop } from "../modules/GameLoop";
import { VehicleRegistry } from "../modules/VehicleRegistry";
import { FleetManager } from "../modules/FleetManager";
import { SimulationClock } from "../modules/SimulationClock";
import { RoadNetwork } from "../modules/RoadNetwork";
import { config } from "../utils/config";
import type { LanePositions } from "../modules/traffic/LanePositions";
import type { Vehicle, VehicleDTO } from "../types";
import type { VehicleStep } from "../modules/ws/vehicleStep";
import path from "path";
import logger from "../utils/logger";

// Mock logger to suppress output and allow assertions
vi.mock("../utils/logger", () => ({
  default: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

const FIXTURE_PATH = path.join(__dirname, "fixtures", "test-network.geojson");

describe("GameLoop", () => {
  let network: RoadNetwork;
  let registry: VehicleRegistry;
  let fleetManager: FleetManager;
  let clock: SimulationClock;
  let gameLoop: GameLoop;
  let updateCalls: { id: string; deltaMs: number }[];
  let origVehicleCount: number;

  beforeEach(() => {
    // The loop measures the time since its last tick with Date.now(). Frozen, a
    // slow machine cannot add to the gap a test sets up.
    vi.useFakeTimers({ toFake: ["Date"] });
    origVehicleCount = config.vehicleCount;
    (config as any).vehicleCount = 3;

    network = new RoadNetwork(FIXTURE_PATH);
    fleetManager = new FleetManager();
    registry = new VehicleRegistry(network, fleetManager);
    clock = new SimulationClock({ startHour: 7, speedMultiplier: 1 });
    updateCalls = [];

    // Load vehicles
    registry.loadFromData();

    gameLoop = new GameLoop(
      registry,
      (vehicle: Vehicle, deltaMs: number) => {
        updateCalls.push({ id: vehicle.id, deltaMs });
      },
      fleetManager,
      clock
    );
  });

  afterEach(() => {
    (config as any).vehicleCount = origVehicleCount;
    gameLoop.stopGameLoop();
    vi.useRealTimers();
  });

  // ─── Activation / deactivation ────────────────────────────────────

  describe("vehicle activation", () => {
    it("should track active vehicles", () => {
      expect(gameLoop.getActiveVehicles().size).toBe(0);
      gameLoop.startVehicleMovement("0", 500);
      expect(gameLoop.getActiveVehicles().has("0")).toBe(true);
      expect(gameLoop.getActiveVehicles().size).toBe(1);
    });

    it("should remove vehicle from active set on stop", () => {
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.stopVehicleMovement("0");
      expect(gameLoop.getActiveVehicles().has("0")).toBe(false);
    });

    it("should report isRunning correctly", () => {
      expect(gameLoop.isRunning()).toBe(false);
      gameLoop.startVehicleMovement("0", 500);
      expect(gameLoop.isRunning()).toBe(true);
      gameLoop.stopVehicleMovement("0");
      expect(gameLoop.isRunning()).toBe(false);
    });
  });

  // ─── Game loop lifecycle ──────────────────────────────────────────

  describe("game loop lifecycle", () => {
    it("should start game loop on first vehicle activation", () => {
      expect(gameLoop.getGameLoopIntervalRef()).toBeNull();
      gameLoop.startVehicleMovement("0", 500);
      expect(gameLoop.getGameLoopIntervalRef()).not.toBeNull();
    });

    it("should stop game loop when last vehicle is deactivated", () => {
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.startVehicleMovement("1", 500);
      gameLoop.stopVehicleMovement("0");
      expect(gameLoop.getGameLoopIntervalRef()).not.toBeNull();
      gameLoop.stopVehicleMovement("1");
      expect(gameLoop.getGameLoopIntervalRef()).toBeNull();
    });

    it("should not create multiple intervals for multiple vehicles", () => {
      gameLoop.startVehicleMovement("0", 500);
      const firstInterval = gameLoop.getGameLoopIntervalRef();
      gameLoop.startVehicleMovement("1", 500);
      expect(gameLoop.getGameLoopIntervalRef()).toBe(firstInterval);
    });

    it("should restart when interval changes", () => {
      gameLoop.startVehicleMovement("0", 500);
      const firstInterval = gameLoop.getGameLoopIntervalRef();
      gameLoop.startVehicleMovement("1", 1000); // different interval
      expect(gameLoop.getGameLoopIntervalRef()).not.toBe(firstInterval);
    });

    it("should restart the running interval immediately when setGameLoopIntervalMs changes it, without needing a vehicle state change", () => {
      gameLoop.startVehicleMovement("0", 500);
      const firstInterval = gameLoop.getGameLoopIntervalRef();
      expect(gameLoop.getGameLoopIntervalMs()).toBe(500);

      gameLoop.setGameLoopIntervalMs(1000);

      expect(gameLoop.getGameLoopIntervalMs()).toBe(1000);
      // The underlying setInterval handle must be a new one — the change
      // takes effect immediately rather than waiting for the next
      // activation/deactivation.
      expect(gameLoop.getGameLoopIntervalRef()).not.toBe(firstInterval);
      expect(gameLoop.getGameLoopIntervalRef()).not.toBeNull();
      // Active vehicles must be preserved across the restart.
      expect(gameLoop.getActiveVehicles().has("0")).toBe(true);
    });

    it("should not restart the interval when setGameLoopIntervalMs is called with the loop stopped", () => {
      expect(gameLoop.getGameLoopIntervalRef()).toBeNull();

      gameLoop.setGameLoopIntervalMs(1000);

      expect(gameLoop.getGameLoopIntervalMs()).toBe(1000);
      expect(gameLoop.getGameLoopIntervalRef()).toBeNull();
    });

    it("should not restart the interval when setGameLoopIntervalMs is called with an unchanged value", () => {
      gameLoop.startVehicleMovement("0", 500);
      const firstInterval = gameLoop.getGameLoopIntervalRef();

      gameLoop.setGameLoopIntervalMs(500);

      expect(gameLoop.getGameLoopIntervalRef()).toBe(firstInterval);
    });
  });

  describe("waiting for what is overdue", () => {
    let steps: VehicleStep[];
    let answer: () => void;

    /** A tick of ten steps that has something to wait for after the fourth. */
    beforeEach(() => {
      steps = [];
      gameLoop.on("step", (step: VehicleStep) => steps.push(step));
      const answered = new Promise<void>((resolve) => {
        answer = resolve;
      });
      let isThere = false;
      void answered.then(() => {
        isThere = true;
      });
      gameLoop.overdue = () => (updateCalls.length >= 4 && !isThere ? answered : null);
      clock.setSpeedMultiplier(20);
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.gameLoopTick();
    });

    it("runs the rest of the tick once it is there, and reports it as one", async () => {
      expect(updateCalls).toHaveLength(4);
      expect(steps).toHaveLength(0);
      answer();
      await vi.waitFor(() => expect(steps).toHaveLength(1));
      expect(updateCalls).toHaveLength(10);
      expect(steps[0].simMs).toBe(10_000);
      expect(gameLoop.getAchievedMultiplier()).toBe(20);
    });

    it("gives up at the next tick, which runs a step and waits again", () => {
      gameLoop.gameLoopTick();
      expect(steps.map(({ simMs }) => simMs)).toEqual([4_000]);
      expect(updateCalls).toHaveLength(5);
      expect(gameLoop.getAchievedMultiplier()).toBe(8);
    });

    it("gives up before the interval is over", async () => {
      await vi.waitFor(() => expect(steps).toHaveLength(1), 2_000);
      expect(steps[0].simMs).toBe(4_000);
    });

    it.each([
      ["the loop stops", () => gameLoop.stopVehicleMovement("0")],
      ["the clock is paused", () => clock.setSpeedMultiplier(0)],
    ])("runs no more steps once %s", async (_, stop) => {
      stop();
      answer();
      await vi.waitFor(() => expect(steps).toHaveLength(1));
      expect(updateCalls).toHaveLength(4);
    });

    it("forgets the tick when the vehicles are replaced", async () => {
      gameLoop.reset();
      answer();
      await new Promise((resolve) => setImmediate(resolve));
      expect(steps).toHaveLength(0);
      expect(updateCalls).toHaveLength(4);
    });
  });

  // ─── gameLoopTick ─────────────────────────────────────────────────

  describe("gameLoopTick", () => {
    it("should update all active vehicles", () => {
      const vehicles = Array.from(registry.getAll().values());
      for (const v of vehicles) {
        gameLoop.startVehicleMovement(v.id, 500);
      }

      gameLoop.gameLoopTick();

      expect(updateCalls).toHaveLength(vehicles.length);
      for (const v of vehicles) {
        expect(updateCalls.map((c) => c.id)).toContain(v.id);
      }
    });

    it("should only update active vehicles", () => {
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.startVehicleMovement("1", 500);

      gameLoop.gameLoopTick();

      expect(updateCalls).toHaveLength(2);
      expect(updateCalls.map((c) => c.id)).toContain("0");
      expect(updateCalls.map((c) => c.id)).toContain("1");
      expect(updateCalls.map((c) => c.id)).not.toContain("2");
    });

    it("should compute correct deltaTime", () => {
      gameLoop.startVehicleMovement("0", 500);

      // The previous tick was a little early
      (gameLoop as any).lastTickAt = Date.now() - 250;

      gameLoop.gameLoopTick();

      expect(updateCalls).toHaveLength(1);
      expect(updateCalls[0].deltaMs).toBeGreaterThanOrEqual(200);
      expect(updateCalls[0].deltaMs).toBeLessThan(1000);
      // Timer jitter does not change the step: every tick is one full interval.
      expect(updateCalls[0].deltaMs).toBe(500);
    });

    it("should emit update events", () => {
      const vehicles = Array.from(registry.getAll().values());
      for (const v of vehicles) {
        gameLoop.startVehicleMovement(v.id, 500);
      }

      const updateEvents: string[] = [];
      gameLoop.on("update", (dto) => updateEvents.push(dto.id));

      gameLoop.gameLoopTick();

      expect(updateEvents).toHaveLength(vehicles.length);
    });

    it("should tick the simulation clock", () => {
      const clockSpy = vi.spyOn(clock, "advance");
      gameLoop.startVehicleMovement("0", 500);

      gameLoop.gameLoopTick();

      expect(clockSpy).toHaveBeenCalledTimes(1);
      clockSpy.mockRestore();
    });

    it("should clamp oversized deltas to 2x the loop interval and warn", () => {
      vi.mocked(logger.warn).mockClear();
      const clockSpy = vi.spyOn(clock, "advance");
      gameLoop.startVehicleMovement("0", 500);

      // Simulate a long stall (e.g. host sleep): timestamps far in the past
      const past = Date.now() - 60_000;
      (gameLoop as any).lastTickAt = past;

      gameLoop.gameLoopTick();

      // Clock delta clamped to 2 × 500ms
      const clockMs = clockSpy.mock.calls.reduce((sum, [ms]) => sum + ms, 0);
      expect(clockMs).toBe(1000);

      // Per-vehicle time clamped too, in steps no longer than usual
      expect(updateCalls.map((c) => c.deltaMs)).toEqual([500, 500]);

      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("clamping"));
      clockSpy.mockRestore();
    });

    it("should not clamp or warn for normal deltas", () => {
      vi.mocked(logger.warn).mockClear();
      gameLoop.startVehicleMovement("0", 500);
      (gameLoop as any).lastTickAt = Date.now() - 250;

      gameLoop.gameLoopTick();

      expect(updateCalls[0].deltaMs).toBeGreaterThanOrEqual(200);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it("should continue updating remaining vehicles when one update throws", () => {
      vi.mocked(logger.error).mockClear();
      gameLoop.updateVehicleFn = (vehicle: Vehicle, deltaMs: number) => {
        if (vehicle.id === "0") throw new Error("boom");
        updateCalls.push({ id: vehicle.id, deltaMs });
      };
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.startVehicleMovement("1", 500);

      expect(() => gameLoop.gameLoopTick()).not.toThrow();

      expect(updateCalls.map((c) => c.id)).toContain("1");
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("vehicle 0"));
    });
  });

  // ─── reset ────────────────────────────────────────────────────────

  describe("reset", () => {
    it("should stop the game loop and clear all state", () => {
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.startVehicleMovement("1", 500);
      expect(gameLoop.isRunning()).toBe(true);

      gameLoop.reset();

      expect(gameLoop.isRunning()).toBe(false);
      expect(gameLoop.getGameLoopIntervalRef()).toBeNull();
      expect(gameLoop.getActiveVehicles().size).toBe(0);
      // Nothing of the old roster's time is made up for after a restart.
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.gameLoopTick();
      expect(updateCalls.map((c) => c.deltaMs)).toEqual([500]);
    });
  });

  // ─── Pacing and steps ─────────────────────────────────────────────

  describe("steps", () => {
    const M = 1 / 111_320;
    let steps: VehicleStep[];

    beforeEach(() => {
      steps = [];
      gameLoop.on("step", (step: VehicleStep) => steps.push(step));
    });

    it("does not let late timers add up to a double tick", () => {
      vi.useRealTimers();
      vi.useFakeTimers();
      gameLoop.startVehicleMovement("0", 500);
      const ran: number[] = [];
      let before = 0;
      gameLoop.on("step", () => {
        ran.push(updateCalls.length - before);
        before = updateCalls.length;
        // The tick, and the timer that began it, were 7 ms late.
        vi.setSystemTime(Date.now() + 7);
      });
      vi.advanceTimersByTime(120_000);
      expect(ran.length).toBeGreaterThan(200);
      expect(new Set(ran)).toEqual(new Set([1]));
    });

    it("tells evenly spaced times however late the ticks run", () => {
      gameLoop.startVehicleMovement("0", 500);
      const start = Date.now();
      [500, 512, 497, 530, 480, 505].reduce((now, gap) => {
        vi.setSystemTime(now + gap);
        gameLoop.gameLoopTick();
        return now + gap;
      }, start);
      const times = steps.map((s) => s.at);
      expect(times.slice(1).map((t, i) => t - times[i])).toEqual([500, 500, 500, 500, 500]);
      steps.slice(1).forEach((s, i) => expect(s.from).toBe(times[i]));
      expect(steps[1].simMs).toBe(500);
    });

    it("goes by the wall again after a pause", () => {
      gameLoop.startVehicleMovement("0", 500);
      vi.setSystemTime(Date.now() + 500);
      gameLoop.gameLoopTick();
      vi.setSystemTime(Date.now() + 60_000);
      gameLoop.gameLoopTick();
      expect(steps[1].at).toBe(Date.now());
      expect(steps[1].from).toBeGreaterThan(steps[0].at);
    });

    it("tells the lane each vehicle is in and the way it took there", () => {
      const passed: string[] = [];
      gameLoop.lanes = {
        passed: ({ id }: Vehicle) => passed.push(id),
        update: () => ({ offset: [3, -1, 5], path: [[20 * M, 0]] }),
        reset: () => {},
      } as unknown as LanePositions;
      gameLoop.updateVehicleFn = (vehicle) => gameLoop.passedEdge(vehicle);
      const updates: VehicleDTO[] = [];
      gameLoop.on("update", (dto: VehicleDTO) => updates.push(dto));
      gameLoop.passedEdge(registry.get("0") as Vehicle); // not in a tick: nobody watches
      gameLoop.startVehicleMovement("0", 500);
      gameLoop.gameLoopTick();
      expect(passed).toEqual(["0"]);
      expect(updates[0].laneOffset).toEqual([3, -1, 5]);
      expect(steps[0].paths.get("0")).toEqual([[20 * M, 0]]);
    });
  });
});
