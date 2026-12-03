import { describe, it, expect } from "vitest";
import type { ConditionDTO } from "@moveet/shared-types";
import {
  MARK_CONDITION,
  MARK_PARKED,
  buildConditionSpec,
  canonicalJson,
  conditionEffects,
  conditionPhase,
  conditionTargetKey,
  conditionTargets,
  conditionTiming,
  conditionsForVehicle,
  describeTarget,
  formatSpan,
  hashSeed,
  isSoleVehicleCondition,
  mergeProfiles,
  nextBoundary,
  resolveVehicleMarks,
  type ConditionDraft,
} from "./conditions";

function condition(overrides: Partial<ConditionDTO> = {}): ConditionDTO {
  return { id: "c1", target: { all: true }, park: {}, state: "active", startsAt: 0, ...overrides };
}

function draft(overrides: Partial<ConditionDraft> = {}): ConditionDraft {
  return {
    targetMode: "all",
    vehicleIds: [],
    fleetIds: [],
    vehicleTypes: [],
    sharePercent: 100,
    profiles: [],
    park: true,
    delaySeconds: null,
    durationMinutes: null,
    label: "",
    ...overrides,
  };
}

describe("conditionPhase", () => {
  it("reads pending, scheduled, active and expired from the clock, not from state", () => {
    expect(conditionPhase(condition({ state: "pending", startsAt: undefined }), 5)).toBe("pending");
    expect(conditionPhase(condition({ state: "scheduled", startsAt: 10 }), 5)).toBe("scheduled");
    // The simulator does not broadcast a delayed start: past startsAt it is active.
    expect(conditionPhase(condition({ state: "scheduled", startsAt: 10 }), 10)).toBe("active");
    expect(conditionPhase(condition({ startsAt: 0, endsAt: 20 }), 20)).toBe("expired");
  });
});

describe("timing copy", () => {
  it("formats spans", () => {
    expect(formatSpan(4_200)).toBe("5s");
    expect(formatSpan(245_000)).toBe("4m 05s");
    expect(formatSpan(3_780_000)).toBe("1h 03m");
    expect(formatSpan(-5)).toBe("0s");
  });

  it("says when a condition starts, ends, or that it does not", () => {
    expect(conditionTiming(condition({ endsAt: 60_000 }), 0)).toBe("1m 00s left");
    expect(conditionTiming(condition(), 0)).toBe("until removed");
    expect(
      conditionTiming(condition({ startsAt: 30_000, durationMs: 300_000, state: "scheduled" }), 0)
    ).toBe("starts in 30s · runs 5m 00s");
    expect(conditionTiming(condition({ state: "pending", startsAt: undefined }), 0)).toBe(
      "waits for the first tick"
    );
    expect(conditionTiming(condition({ endsAt: 1 }), 2)).toBe("ended");
  });
});

describe("describing a condition", () => {
  it("lists parked first, then one chip per fault group", () => {
    expect(
      conditionEffects({
        park: {},
        faults: {
          signal: { lossProbability: 0.3, storeAndForward: true },
          gpsDrift: { sigmaMeters: 5, tauSeconds: 1 },
        },
      })
    ).toEqual(["parked", "weak signal", "GPS drift"]);
  });

  it("names targets, counts long lists and shows the share", () => {
    const names = { vehicles: new Map([["7", "Unit 7"]]), fleets: new Map([["n", "North"]]) };
    expect(describeTarget({ all: true }, names)).toBe("All vehicles");
    expect(describeTarget({ vehicleIds: ["7", "8"] }, names)).toBe("Unit 7, 8");
    expect(describeTarget({ vehicleIds: ["1", "2", "3"] }, names)).toBe("3 vehicles");
    expect(describeTarget({ fleetIds: ["n"], vehicleTypes: ["truck"], fraction: 0.3 }, names)).toBe(
      "fleet North + trucks · 30%"
    );
  });

  it("layers profiles group by group, later wins", () => {
    expect(
      mergeProfiles([
        {
          signal: { lossProbability: 0.1, storeAndForward: false },
          battery: { initialPercent: 50, drainPercentPerHour: 1, dieAtPercent: 1 },
        },
        { signal: { lossProbability: 1, storeAndForward: true } },
      ])
    ).toEqual({
      signal: { lossProbability: 1, storeAndForward: true },
      battery: { initialPercent: 50, drainPercentPerHour: 1, dieAtPercent: 1 },
    });
  });
});

describe("membership (port of the simulator's targeting)", () => {
  it("hashes exactly like the simulator's hashSeed", () => {
    // Reference values computed with apps/simulator/src/utils/rng.ts.
    expect(hashSeed(0, "a|1")).toBe(1481426899);
    expect(hashSeed(42, "north-weak-signal|7")).toBe(406810205);
    expect(hashSeed(1337, "")).toBe(2166135036);
  });

  it("keys a generated-id condition by its spec content, a named one by its id", () => {
    const generated = condition({ id: "c4", target: { all: true, fraction: 0.5 }, park: {} });
    expect(conditionTargetKey(generated)).toBe(
      canonicalJson({ park: {}, target: { all: true, fraction: 0.5 } })
    );
    expect(conditionTargetKey(condition({ id: "north" }))).toBe("north");
  });

  it("picks the same fraction of vehicles as the simulator's ConditionManager", () => {
    // Reference membership from the simulator's ConditionManager, seed 7.
    const cars = ["1", "2", "4", "5", "6", "7", "8", "x9", "veh-10", "zz"];
    const generated = condition({
      id: "c1",
      target: { vehicleTypes: ["car"], fraction: 0.5 },
      faults: { gpsDrift: { sigmaMeters: 5, tauSeconds: 10 } },
      park: undefined,
    });
    const picked = cars.filter((id) => conditionTargets(generated, { id, type: "car" }, 7));
    expect(picked).toEqual(["x9", "veh-10", "zz"]);

    const named = condition({ id: "half-fleet", target: { all: true, fraction: 0.4 } });
    const all = [...cars, "3", "veh-11"].sort();
    const pickedNamed = all.filter((id) => conditionTargets(named, { id }, 7));
    expect(pickedNamed.sort()).toEqual(["1", "2", "3", "4", "5", "6", "7", "8"].sort());
  });

  it("matches the selectors as a union", () => {
    const c = condition({ target: { vehicleIds: ["a"], fleetIds: ["f"], vehicleTypes: ["bus"] } });
    expect(conditionTargets(c, { id: "a" }, 0)).toBe(true);
    expect(conditionTargets(c, { id: "b", fleetId: "f" }, 0)).toBe(true);
    expect(conditionTargets(c, { id: "c", type: "bus" }, 0)).toBe(true);
    expect(conditionTargets(c, { id: "d", type: "car", fleetId: "g" }, 0)).toBe(false);
  });

  it("marks only vehicles under an ACTIVE condition, parked outranking the rest", () => {
    const list = [
      condition({
        id: "drift",
        target: { vehicleIds: ["a", "b"] },
        park: undefined,
        faults: { gpsDrift: { sigmaMeters: 1, tauSeconds: 1 } },
      }),
      condition({ id: "park-b", target: { vehicleIds: ["b"] } }),
      condition({ id: "later", target: { vehicleIds: ["c"] }, startsAt: 100, state: "scheduled" }),
    ];
    const marks = resolveVehicleMarks(list, [{ id: "a" }, { id: "b" }, { id: "c" }], 0, 50);
    expect(marks.get("a")).toBe(MARK_CONDITION);
    expect(marks.get("b")).toBe(MARK_PARKED);
    expect(marks.has("c")).toBe(false);
    expect(resolveVehicleMarks(list, [{ id: "c" }], 0, 100).get("c")).toBe(MARK_PARKED);
  });

  it("lists a vehicle's live conditions and tells sole from shared", () => {
    const sole = condition({ id: "s", target: { vehicleIds: ["a"] } });
    const shared = condition({
      id: "f",
      target: { all: true },
      park: undefined,
      faults: { battery: { initialPercent: 1, drainPercentPerHour: 1, dieAtPercent: 0 } },
    });
    const ended = condition({ id: "e", target: { vehicleIds: ["a"] }, endsAt: 1 });
    expect(conditionsForVehicle([sole, shared, ended], { id: "a" }, 0, 5).map((c) => c.id)).toEqual(
      ["s", "f"]
    );
    expect(isSoleVehicleCondition(sole, "a")).toBe(true);
    expect(isSoleVehicleCondition(shared, "a")).toBe(false);
  });

  it("finds the next boundary to wake at", () => {
    expect(
      nextBoundary([condition({ startsAt: 10, endsAt: 50 }), condition({ startsAt: 30 })], 20)
    ).toBe(30);
    expect(nextBoundary([condition({ startsAt: 0 })], 20)).toBeUndefined();
  });
});

describe("buildConditionSpec", () => {
  it("builds the POST /conditions body", () => {
    expect(
      buildConditionSpec(
        draft({
          targetMode: "types",
          vehicleTypes: ["truck"],
          sharePercent: 30,
          profiles: [{ signal: { lossProbability: 0.35, storeAndForward: true } }],
          park: false,
          delaySeconds: 15,
          durationMinutes: 10,
          label: "  North tunnel ",
        })
      )
    ).toEqual({
      label: "North tunnel",
      target: { vehicleTypes: ["truck"], fraction: 0.3 },
      faults: { signal: { lossProbability: 0.35, storeAndForward: true } },
      delayMs: 15_000,
      durationMs: 600_000,
    });
  });

  it("sends park alone, with no fraction at 100% and no timing when unset", () => {
    expect(buildConditionSpec(draft())).toEqual({ target: { all: true }, park: {} });
  });

  it("says what is missing", () => {
    expect(buildConditionSpec(draft({ park: false }))).toEqual({
      error: "Pick at least one effect",
    });
    expect(buildConditionSpec(draft({ targetMode: "vehicles" }))).toEqual({
      error: "Pick at least one vehicle",
    });
    expect(buildConditionSpec(draft({ targetMode: "fleets" }))).toEqual({
      error: "Pick at least one fleet",
    });
    expect(buildConditionSpec(draft({ sharePercent: 0 }))).toEqual({
      error: "Share must be between 1 and 100%",
    });
    expect(buildConditionSpec(draft({ durationMinutes: 0 }))).toEqual({
      error: "Duration must be more than 0",
    });
  });
});
