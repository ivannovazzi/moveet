import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../modules/FleetManager";
import { GameLoop } from "../modules/GameLoop";
import { SimulationClock } from "../modules/SimulationClock";
import { MAX_STEP_MS, SimulationEngine, splitIntoSteps } from "../modules/SimulationEngine";
import type { VehicleRegistry } from "../modules/VehicleRegistry";
import type { Vehicle } from "../types";
import { SimulationRandom } from "../utils/simulationRandom";
import { SimulationTimers } from "../utils/timers";
import { createThrottledLog } from "../utils/throttledLog";
import logger from "../utils/logger";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const START = new Date("2024-01-01T07:00:00Z");
const vehicle = (id: string) => ({ id, currentEdge: { start: {}, end: {} } }) as Vehicle;

describe("SimulationClock", () => {
  it("keeps the timeline going when the calendar is moved or reset", () => {
    const clock = new SimulationClock({ startTime: START, utc: true });
    clock.advance(60_000);
    const before = clock.timeline();
    clock.setTime(new Date("2024-01-01T17:00:00Z"));
    expect(clock.timeline()).toBe(before);
    clock.advance(1_000);
    clock.reset();
    expect(clock.timeline()).toBe(before + 1_000);
    expect(clock.now()).toBe(START.getTime());
  });

  it("reads hours in UTC when asked, whatever the machine's zone", () => {
    expect(new SimulationClock({ startTime: START, utc: true }).getHour()).toBe(7);
  });
});

describe("SimulationTimers", () => {
  let clock: SimulationClock;
  let timers: SimulationTimers;
  const fired: string[] = [];
  const pass = (ms: number) => {
    clock.advance(ms);
    timers.runDue();
  };

  beforeEach(() => {
    clock = new SimulationClock({ startTime: START, utc: true });
    timers = new SimulationTimers(clock);
    fired.length = 0;
  });

  it("fires in deadline order, then creation order", () => {
    timers.setTimeout(() => fired.push("late"), 900);
    timers.setTimeout(() => fired.push("early 1"), 300);
    timers.setTimeout(() => fired.push("early 2"), 300);
    pass(200);
    expect(fired).toEqual([]);
    pass(800);
    expect(fired).toEqual(["early 1", "early 2", "late"]);
    expect(timers.size).toBe(0);
  });

  it("fires an interval once per step when the step is longer than the period", () => {
    const handle = timers.setInterval(() => fired.push("tick"), 300);
    pass(1_000);
    pass(1_000);
    expect(fired).toEqual(["tick", "tick"]);
    timers.clear(handle);
    pass(1_000);
    expect(fired).toHaveLength(2);
  });

  it("lets a callback clear its own interval and survives one that throws", () => {
    const handle = timers.setInterval(() => {
      fired.push("once");
      timers.clear(handle);
    }, 100);
    timers.setTimeout(() => {
      throw new Error("boom");
    }, 100);
    timers.setTimeout(() => fired.push("after"), 100);
    pass(100);
    pass(100);
    expect(fired).toEqual(["once", "after"]);
  });
});

describe("SimulationEngine", () => {
  it("runs clock, timers, systems and vehicles in a fixed order", () => {
    const clock = new SimulationClock({ startTime: START, utc: true });
    const order: string[] = [];
    const engine = new SimulationEngine(clock, (v) => order.push(`move ${v.id}`));
    engine.timers.setTimeout(() => order.push("timer"), 1_000);
    const remove = engine.addSystem({
      name: "physics",
      beforeVehicles: ({ index, dtMs, now }) =>
        order.push(`before ${index} ${dtMs} ${now - START.getTime()}`),
      afterVehicles: () => order.push("after"),
    });

    engine.step(1_000, [vehicle("a"), vehicle("b")]);
    expect(order).toEqual(["timer", "before 0 1000 1000", "move a", "move b", "after"]);

    remove();
    order.length = 0;
    engine.step(500, [vehicle("a")]);
    expect(order).toEqual(["move a"]);
    expect(engine.steps).toBe(2);
  });

  it("cuts long stretches into equal steps no longer than the maximum", () => {
    expect(splitIntoSteps(500)).toEqual({ count: 1, stepMs: 500 });
    expect(splitIntoSteps(5_000)).toEqual({ count: 5, stepMs: MAX_STEP_MS });
    expect(splitIntoSteps(2_500).stepMs * splitIntoSteps(2_500).count).toBeCloseTo(2_500, 9);
    expect(splitIntoSteps(0).count).toBe(0);
  });
});

describe("GameLoop when the machine cannot keep up", () => {
  let nowMs: number;
  let steps: number[];
  let loop: GameLoop;
  let clock: SimulationClock;
  let updates: number;

  beforeEach(() => {
    vi.mocked(logger.warn).mockClear();
    nowMs = 0;
    steps = [];
    updates = 0;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    clock = new SimulationClock({ startTime: START, utc: true });
    const registry = { get: vehicle } as unknown as VehicleRegistry;
    loop = new GameLoop(
      registry,
      (_vehicle, dtMs) => {
        steps.push(dtMs);
        nowMs += 200; // a slow machine: 200 ms of work per step
      },
      new FleetManager(),
      clock,
      500
    );
    vi.spyOn(loop, "emit").mockImplementation((event) => {
      if (event === "update") updates++;
      return true;
    });
    loop.getActiveVehicles().add("a");
  });

  afterEach(() => vi.restoreAllMocks());

  it("slows simulated time down instead of taking longer steps, and says so", () => {
    clock.setSpeedMultiplier(20); // 10 steps of 1000 ms per tick

    for (let i = 0; i < 30; i++) loop.gameLoopTick();

    // The budget is 350 ms of a 500 ms interval, so two steps fit.
    expect(steps).toHaveLength(60);
    expect(new Set(steps)).toEqual(new Set([1_000]));
    expect(clock.elapsed()).toBe(60_000);
    // Clients still get one update per tick.
    expect(updates).toBe(30);
    expect(loop.getAchievedMultiplier()).toBeCloseTo(4, 0);
    // Once, not on each of the thirty ticks.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("cannot keep up with 20x"));
  });

  it("measures afresh after a change of speed", () => {
    clock.setSpeedMultiplier(3600);
    for (let i = 0; i < 30; i++) loop.gameLoopTick();
    expect(loop.getAchievedMultiplier()).toBeCloseTo(4, 6);

    clock.setSpeedMultiplier(1);
    expect(loop.getAchievedMultiplier()).toBe(1);
    loop.gameLoopTick();
    expect(loop.getAchievedMultiplier()).toBe(1);
  });

  it("counts the time a tick came too late for as not reached", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      loop.gameLoopTick();
      for (let i = 0; i < 40; i++) {
        vi.setSystemTime(Date.now() + 4 * 500);
        loop.gameLoopTick();
      }
      // Two of every four intervals are made up for.
      expect(loop.getAchievedMultiplier()).toBeCloseTo(0.5, 2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the asked-for multiplier while it keeps up", () => {
    loop.gameLoopTick();
    expect(loop.getAchievedMultiplier()).toBe(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("SimulationRandom", () => {
  it("gives each name its own stream, the same for the same seed", () => {
    const draw = (random: SimulationRandom, name: string) =>
      Array.from({ length: 5 }, () => random.stream(name).next());
    const first = new SimulationRandom(7);
    const second = new SimulationRandom(7);
    // Extra draws elsewhere do not shift a stream.
    second.stream("placement").next();

    expect(draw(first, "movement")).toEqual(draw(second, "movement"));
    expect(draw(first, "movement")).not.toEqual(draw(first, "placement"));
    expect(draw(new SimulationRandom(8), "movement")).not.toEqual(
      draw(new SimulationRandom(7), "movement")
    );
  });

  it("makes valid, reproducible UUIDs from a seed", () => {
    const uuid = new SimulationRandom(3).uuid();
    expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new SimulationRandom(3).uuid()).toBe(uuid);
    expect(new SimulationRandom().uuid()).not.toBe(new SimulationRandom().uuid());
  });
});

describe("createThrottledLog", () => {
  it("writes the first message, then one per interval with the number held back", () => {
    vi.useFakeTimers();
    try {
      const write = vi.fn();
      const log = createThrottledLog(write, 1_000);
      log("a");
      log("b");
      log("c");
      vi.advanceTimersByTime(1_000);
      log("d");
      expect(write.mock.calls).toEqual([["a"], ["d (2 similar suppressed)"]]);
    } finally {
      vi.useRealTimers();
    }
  });
});
