import { describe, it, expect } from "vitest";
import {
  ConditionManager,
  ConditionConflictError,
  ConditionLimitError,
} from "../../modules/conditions";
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

    it("spreads a fraction evenly over sequential vehicle ids", () => {
      // FNV alone clusters keys that differ only in their last characters, so
      // a 50% share of ids 0..10 could pick none of them.
      const ids = Array.from({ length: 1000 }, (_, i) => String(i));
      for (const seed of [0, 7, 42]) {
        for (const fraction of [0.1, 0.5, 0.9]) {
          for (const id of ["share", undefined]) {
            const pick = () => {
              const { conditions, at } = manager(seed);
              conditions.add({
                ...(id ? { id } : {}),
                target: { all: true, fraction },
                faults: DRIFT,
              });
              return ids.filter((v) => conditions.faultLayers(v, at()).length > 0);
            };
            const picked = pick();
            expect(Math.abs(picked.length / ids.length - fraction)).toBeLessThan(0.04);
            expect(pick()).toEqual(picked);
          }
        }
      }
    });

    it("targets the same share for an unnamed condition however many came before it", () => {
      const ids = Array.from({ length: 200 }, (_, i) => `v${i}`);
      const spec = { target: { all: true, fraction: 0.5 }, faults: DRIFT };
      const first = manager(7);
      first.conditions.add(spec);
      const second = manager(7);
      second.conditions.add({ target: { vehicleIds: ["x"] }, faults: WEAK });
      second.conditions.add(spec);

      const pick = (m: ReturnType<typeof manager>) =>
        ids.filter((id) => m.conditions.faultLayers(id, m.at()).includes(DRIFT));
      expect(pick(second)).toEqual(pick(first));
    });

    it("keeps a running condition's share when the seed changes", () => {
      const ids = Array.from({ length: 200 }, (_, i) => `v${i}`);
      let seed = 7;
      const conditions = new ConditionManager({ now: () => T0, seed: () => seed });
      conditions.add({ id: "half", target: { all: true, fraction: 0.5 }, faults: DRIFT });
      const pick = () => ids.filter((id) => conditions.faultLayers(id, T0).length > 0);

      const before = pick();
      seed = 8;
      expect(pick()).toEqual(before);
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

    it("lists a boot condition as pending, without anchoring it", () => {
      let now = T0;
      const conditions = new ConditionManager({
        now: () => now,
        conditions: [{ id: "boot", target: { all: true }, faults: DRIFT, delayMs: 1000 }],
      });
      const [listed] = conditions.list();
      expect(listed.state).toBe("pending");
      expect(listed.startsAt).toBeUndefined();
      expect(conditions.get("boot")?.state).toBe("pending");

      now = T0 + 60_000;
      conditions.faultLayers("a", now);
      expect(conditions.get("boot")).toMatchObject({ state: "scheduled", startsAt: T0 + 61_000 });
    });
  });

  describe("membership", () => {
    /** A manager over a mutable roster, for the published `vehicleIds`. */
    function rostered(roster: string[], facts = FACTS) {
      const now = T0;
      const conditions = new ConditionManager({
        now: () => now,
        seed: () => 7,
        vehicleFacts: (id) => facts[id],
        vehicleIds: () => roster,
        conditions: [{ id: "boot", target: { vehicleTypes: ["truck"] }, faults: DRIFT }],
      });
      const seen: ConditionDTO[][] = [];
      conditions.on("conditions", (list: ConditionDTO[]) => seen.push(list));
      return { conditions, seen, at: () => now };
    }
    const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

    it("publishes the vehicles a condition holds, the same set the faults go to", () => {
      const ids = Array.from({ length: 300 }, (_, i) => String(i));
      const facts = Object.fromEntries(ids.map((id) => [id, { type: "car" as VehicleType }]));
      const { conditions, at } = rostered(ids, facts);
      const half = conditions.add({
        id: "half",
        target: { all: true, fraction: 0.5 },
        faults: WEAK,
      });

      const faulted = ids.filter((id) => conditions.faultLayers(id, at()).includes(WEAK));
      expect(half.vehicleIds).toEqual(faulted);
      expect(conditions.get("half")?.vehicleIds).toEqual(faulted);
      expect(conditions.list().find((c) => c.id === "half")?.vehicleIds).toEqual(faulted);
    });

    it("leaves a pending condition without members and announces them once it starts", async () => {
      const { conditions, seen, at } = rostered(["a", "b", "c", "d"]);
      expect(conditions.get("boot")?.vehicleIds).toBeUndefined();

      conditions.faultLayers("a", at());
      conditions.faultLayers("b", at());
      await flush();
      expect(seen).toHaveLength(1);
      expect(seen[0][0]).toMatchObject({ id: "boot", state: "active", vehicleIds: ["b", "c"] });
    });

    it("re-announces when the roster changes who a condition holds, and only then", async () => {
      const roster = ["a", "b"];
      const facts: Record<string, { type: VehicleType; fleetId?: string }> = { ...FACTS };
      const { conditions, seen, at } = rostered(roster, facts);
      conditions.faultLayers("a", at());
      await flush();
      expect(seen.at(-1)?.[0].vehicleIds).toEqual(["b"]);

      // A car joins: nobody new is held, so nothing is sent.
      roster.push("x");
      facts.x = { type: "car" };
      conditions.vehiclesChanged();
      await flush();
      expect(seen).toHaveLength(1);

      // Two trucks join in one burst: one announcement.
      roster.push("c", "y");
      facts.y = { type: "truck" };
      conditions.vehiclesChanged();
      conditions.vehiclesChanged();
      await flush();
      expect(seen).toHaveLength(2);
      expect(seen[1][0].vehicleIds).toEqual(["b", "c", "y"]);

      // The roster empties (a reset): the members go with it.
      roster.length = 0;
      conditions.vehiclesChanged();
      await flush();
      expect(seen[2][0].vehicleIds).toEqual([]);
    });
  });

  describe("lifecycle", () => {
    it("restarts generated ids after clear()", () => {
      const { conditions } = manager();
      conditions.add({ target: { all: true }, faults: DRIFT });
      conditions.add({ target: { all: true }, faults: DRIFT });
      conditions.clear();
      expect(conditions.add({ target: { all: true }, faults: DRIFT }).id).toBe("c1");
    });

    it("refuses more than 1000 live conditions", () => {
      const { conditions } = manager();
      for (let i = 0; i < 1000; i++) conditions.add({ target: { all: true }, faults: DRIFT });
      expect(() => conditions.add({ target: { all: true }, faults: DRIFT })).toThrow(
        ConditionLimitError
      );
    });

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
