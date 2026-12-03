import { describe, it, expect } from "vitest";
import { ConditionManager, ConditionConflictError } from "../../modules/conditions";
import {
  conditionSpecSchema,
  parseConditionsEnv,
  parseStartPointsEnv,
} from "../../modules/conditions/schema";
import type { ConditionDTO, DeviceFaultProfile, VehicleType } from "../../types";

const T0 = 1_700_000_000_000;

const FACTS: Record<string, { type: VehicleType; fleetId?: string }> = {
  a: { type: "car", fleetId: "north" },
  b: { type: "truck", fleetId: "north" },
  c: { type: "truck" },
  d: { type: "bus", fleetId: "south" },
};

function manager(seed?: number) {
  let now = T0;
  const conditions = new ConditionManager({
    now: () => now,
    seed: () => seed,
    vehicleFacts: (id) => FACTS[id],
  });
  return {
    conditions,
    advance(ms: number) {
      now += ms;
    },
    at: () => now,
  };
}

const DRIFT: DeviceFaultProfile = { gpsDrift: { sigmaMeters: 8, tauSeconds: 30 } };
const WEAK: DeviceFaultProfile = {
  signal: { lossProbability: 0.5, storeAndForward: true },
};
const LOW_BATTERY: DeviceFaultProfile = {
  battery: { initialPercent: 12, drainPercentPerHour: 20, dieAtPercent: 3 },
};

describe("ConditionManager", () => {
  describe("targeting", () => {
    it("matches by id, fleet, type and all as a union", () => {
      const { conditions, at } = manager();
      conditions.add({ target: { vehicleIds: ["d"] }, faults: DRIFT });
      conditions.add({ target: { fleetIds: ["north"] }, faults: WEAK });
      conditions.add({ target: { vehicleTypes: ["truck"] }, faults: LOW_BATTERY });

      expect(conditions.faultLayers("a", at())).toEqual([WEAK]);
      expect(conditions.faultLayers("b", at())).toEqual([WEAK, LOW_BATTERY]);
      expect(conditions.faultLayers("c", at())).toEqual([LOW_BATTERY]);
      expect(conditions.faultLayers("d", at())).toEqual([DRIFT]);
      expect(conditions.faultLayers("unknown", at())).toEqual([]);
    });

    it("keeps a deterministic share of the fleet under fraction", () => {
      const ids = Array.from({ length: 400 }, (_, i) => `v${i}`);
      const pick = (seed: number) => {
        const { conditions, at } = manager(seed);
        conditions.add({ id: "half", target: { all: true, fraction: 0.5 }, faults: DRIFT });
        return ids.filter((id) => conditions.faultLayers(id, at()).length > 0);
      };

      const first = pick(7);
      expect(pick(7)).toEqual(first);
      expect(first.length).toBeGreaterThan(160);
      expect(first.length).toBeLessThan(240);
      // A different seed selects a different subset.
      expect(pick(8)).not.toEqual(first);
    });
  });

  describe("composition", () => {
    it("returns every active layer in creation order, so several conditions stack", () => {
      const { conditions, at } = manager();
      conditions.add({ target: { vehicleIds: ["a"] }, faults: WEAK });
      conditions.add({ target: { all: true }, faults: DRIFT });
      conditions.add({ target: { vehicleIds: ["a"] }, faults: LOW_BATTERY });

      expect(conditions.faultLayers("a", at())).toEqual([WEAK, DRIFT, LOW_BATTERY]);
    });

    it("puts the parked drift layer below explicit fault layers", () => {
      const { conditions, at } = manager();
      conditions.add({ target: { vehicleIds: ["a"] }, faults: DRIFT });
      conditions.add({ target: { vehicleIds: ["a"] }, park: { jitterMeters: 2 } });

      const layers = conditions.faultLayers("a", at());
      expect(layers[0]).toEqual({ gpsDrift: { sigmaMeters: 2, tauSeconds: 60 } });
      expect(layers[1]).toBe(DRIFT);
      expect(conditions.parkFor("a", at())).toEqual({ jitterMeters: 2 });
      expect(conditions.parkFor("b", at())).toBeUndefined();
    });

    it("gives a park condition a 3 m wander by default and none at jitterMeters 0", () => {
      const { conditions, at } = manager();
      conditions.add({ target: { vehicleIds: ["a"] }, park: {} });
      conditions.add({ target: { vehicleIds: ["b"] }, park: { jitterMeters: 0 } });

      expect(conditions.faultLayers("a", at())).toEqual([
        { gpsDrift: { sigmaMeters: 3, tauSeconds: 60 } },
      ]);
      expect(conditions.faultLayers("b", at())).toEqual([]);
      expect(conditions.parkFor("b", at())).toEqual({ jitterMeters: 0 });
    });
  });

  describe("time", () => {
    it("starts after delayMs and expires after durationMs", () => {
      const { conditions, advance, at } = manager();
      const created = conditions.add({
        target: { all: true },
        faults: DRIFT,
        delayMs: 1000,
        durationMs: 5000,
      });
      expect(created).toMatchObject({ state: "scheduled", startsAt: T0 + 1000, endsAt: T0 + 6000 });
      expect(conditions.faultLayers("a", at())).toEqual([]);

      advance(1000);
      expect(conditions.faultLayers("a", at())).toEqual([DRIFT]);
      expect(conditions.list()[0].state).toBe("active");

      advance(5000);
      expect(conditions.faultLayers("a", at())).toEqual([]);
      expect(conditions.list()).toEqual([]);
      expect(conditions.hasAny()).toBe(false);
    });

    it("announces the new set when a condition expires", () => {
      const { conditions, advance, at } = manager();
      const seen: ConditionDTO[][] = [];
      conditions.on("conditions", (list: ConditionDTO[]) => seen.push(list));
      conditions.add({ id: "short", target: { all: true }, faults: DRIFT, durationMs: 100 });
      conditions.add({ id: "long", target: { all: true }, faults: WEAK });

      advance(100);
      conditions.faultLayers("a", at());

      expect(seen.map((list) => list.map((c) => c.id))).toEqual([
        ["short"],
        ["short", "long"],
        ["long"],
      ]);
    });

    it("anchors boot conditions at their first evaluation, not at construction", () => {
      let now = T0;
      const conditions = new ConditionManager({
        now: () => now,
        conditions: [{ id: "boot", target: { all: true }, faults: DRIFT, delayMs: 1000 }],
      });
      expect(conditions.hasAny()).toBe(true);

      // The run's clock jumps (a headless runner swaps in simulated time).
      now = T0 + 3_600_000;
      expect(conditions.faultLayers("a", now)).toEqual([]);
      now += 1000;
      expect(conditions.faultLayers("a", now)).toEqual([DRIFT]);
      expect(conditions.get("boot")?.startsAt).toBe(T0 + 3_600_000 + 1000);
    });
  });

  describe("lifecycle", () => {
    it("generates sequential ids and rejects a duplicate one", () => {
      const { conditions } = manager();
      expect(conditions.add({ target: { all: true }, faults: DRIFT }).id).toBe("c1");
      expect(conditions.add({ target: { all: true }, faults: DRIFT }).id).toBe("c2");
      conditions.add({ id: "tunnel", target: { all: true }, faults: WEAK });
      expect(() => conditions.add({ id: "tunnel", target: { all: true }, faults: WEAK })).toThrow(
        ConditionConflictError
      );
    });

    it("removes one condition or all of them", () => {
      const { conditions, at } = manager();
      conditions.add({ id: "park", target: { vehicleIds: ["a"] }, park: {} });
      conditions.add({ target: { all: true }, faults: DRIFT });

      expect(conditions.remove("park")).toBe(true);
      expect(conditions.remove("park")).toBe(false);
      expect(conditions.parkFor("a", at())).toBeUndefined();
      expect(conditions.clear()).toBe(1);
      expect(conditions.hasAny()).toBe(false);
    });
  });
});

describe("condition and start point schemas", () => {
  it("accepts several fault groups plus park in one condition", () => {
    const parsed = conditionSpecSchema.safeParse({
      target: { fleetIds: ["north"], fraction: 0.3 },
      faults: { ...WEAK, ...DRIFT, reporting: { periodMs: 10_000, jitterMs: 500 } },
      park: { jitterMeters: 4 },
      durationMs: 60_000,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a condition with no target selector, no effect, or a typo", () => {
    expect(conditionSpecSchema.safeParse({ target: {}, faults: DRIFT }).success).toBe(false);
    expect(conditionSpecSchema.safeParse({ target: { all: true } }).success).toBe(false);
    expect(conditionSpecSchema.safeParse({ target: { all: true }, faults: {} }).success).toBe(
      false
    );
    expect(
      conditionSpecSchema.safeParse({ target: { all: true }, faults: { gpsDrfit: {} } }).success
    ).toBe(false);
    expect(
      conditionSpecSchema.safeParse({
        target: { all: true },
        faults: { reporting: { periodMs: 100, jitterMs: 200 } },
      }).success
    ).toBe(false);
  });

  it("parses the env vars and fails loudly on bad input", () => {
    expect(parseConditionsEnv("")).toEqual([]);
    expect(parseStartPointsEnv("  ")).toEqual([]);
    expect(
      parseConditionsEnv(JSON.stringify([{ target: { vehicleIds: ["7"] }, park: {} }]))
    ).toEqual([{ target: { vehicleIds: ["7"] }, park: {} }]);
    expect(() => parseConditionsEnv("{nope")).toThrow(/CONDITIONS is not valid JSON/);
    expect(() => parseStartPointsEnv(JSON.stringify([{ position: [-1.3, 36.8] }]))).toThrow(
      /Invalid START_POINTS/
    );
    expect(() =>
      parseStartPointsEnv(JSON.stringify([{ all: true, position: [136.8, -1.3] }]))
    ).toThrow(/latitude/);
  });
});
