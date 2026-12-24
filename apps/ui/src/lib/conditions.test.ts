import { describe, it, expect } from "vitest";
import { FAULT_PRESETS } from "./faultPresets";
import type { ConditionDTO } from "@moveet/shared-types";
import {
  MARK_CONDITION,
  MARK_PARKED,
  buildConditionSpec,
  conditionEffects,
  conditionPhase,
  conditionTiming,
  conditionsForVehicle,
  describeTarget,
  formatSpan,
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

  it("calls an effect what the form called it when it was chosen", () => {
    const profile = (id: string) => FAULT_PRESETS.find((p) => p.id === id)?.profile ?? {};
    expect(
      conditionEffects({
        park: {},
        faults: { ...profile("low-battery"), ...profile("chatty"), ...profile("frozen-gps") },
      })
    ).toEqual(["parked", "Chatty", "Frozen GPS", "Low battery"]);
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

describe("membership (published by the simulator)", () => {
  it("marks only vehicles under an ACTIVE condition, parked outranking the rest", () => {
    const list = [
      condition({
        id: "drift",
        target: { all: true },
        vehicleIds: ["a", "b"],
        park: undefined,
        faults: { gpsDrift: { sigmaMeters: 1, tauSeconds: 1 } },
      }),
      condition({ id: "park-b", target: { vehicleIds: ["b"] }, vehicleIds: ["b"] }),
      condition({
        id: "later",
        target: { vehicleIds: ["c"] },
        vehicleIds: ["c"],
        startsAt: 100,
        state: "scheduled",
      }),
      condition({ id: "boot", target: { all: true }, state: "pending", startsAt: undefined }),
    ];
    const marks = resolveVehicleMarks(list, 50);
    expect([...marks]).toEqual([
      ["a", MARK_CONDITION],
      ["b", MARK_PARKED],
    ]);
    expect(resolveVehicleMarks(list, 100).get("c")).toBe(MARK_PARKED);
  });

  it("trusts the published members, not the selectors", () => {
    // A 50% share: the selector says everyone, the simulator says who.
    const half = condition({ target: { all: true, fraction: 0.5 }, vehicleIds: ["b"] });
    expect(resolveVehicleMarks([half], 5).has("a")).toBe(false);
    expect(conditionsForVehicle([half], "a", 5)).toEqual([]);
    expect(conditionsForVehicle([half], "b", 5)).toEqual([half]);
  });

  it("lists a vehicle's live conditions and tells sole from shared", () => {
    const sole = condition({ id: "s", target: { vehicleIds: ["a"] }, vehicleIds: ["a"] });
    const shared = condition({
      id: "f",
      target: { all: true },
      vehicleIds: ["a", "b"],
      park: undefined,
      faults: { battery: { initialPercent: 1, drainPercentPerHour: 1, dieAtPercent: 0 } },
    });
    const ended = condition({
      id: "e",
      target: { vehicleIds: ["a"] },
      vehicleIds: ["a"],
      endsAt: 1,
    });
    expect(conditionsForVehicle([sole, shared, ended], "a", 5).map((c) => c.id)).toEqual([
      "s",
      "f",
    ]);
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
