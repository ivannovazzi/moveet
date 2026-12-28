import { describe, expect, it } from "vitest";
import type { VehicleInfo } from "@/hooks/vehicleStore";
import type { Fleet } from "@/types";
import { FleetCount, type FleetFilter } from "./fleetCount";
import { GroundPlane, type HexCount } from "./hexCount";

const plane = new GroundPlane(10, 45);
const everyone: FleetFilter = {
  fleets: new Map(),
  hiddenFleets: new Set(),
  hiddenTypes: new Set(),
};

function storeOf(count: number) {
  return {
    slots: count,
    lat: Array.from({ length: count }, (_, i) => 45 + (i % 7) * 0.01),
    lng: Array.from({ length: count }, (_, i) => 10 + (i % 5) * 0.01),
    infoAt: (slot: number): VehicleInfo | undefined => infos[slot],
  };
}
const infos = Array.from(
  { length: 100 },
  (_, i) => ({ id: `v${i}`, name: "", type: i % 2 ? "truck" : "car" }) as VehicleInfo
);

function sum({ counts, cells }: HexCount): number {
  return counts.subarray(0, cells).reduce((a, b) => a + b, 0);
}

describe("FleetCount", () => {
  it("shows nothing of a count before all of it is done", () => {
    const fleet = new FleetCount(plane);
    const store = storeOf(100);
    fleet.begin(300, everyone, store.slots);
    expect(fleet.proceed(store, 60)).toBe(false);
    expect(fleet.now.cells).toBe(0);
    expect(fleet.proceed(store, 60)).toBe(true);
    expect(sum(fleet.now)).toBe(100);
    expect(fleet.isCounting).toBe(false);

    fleet.begin(300, everyone, 50);
    fleet.proceed(store, 60);
    expect(sum(fleet.now)).toBe(50);
    expect(sum(fleet.before)).toBe(100);
  });

  it("leaves out what a filter hides and what has no place yet", () => {
    const fleet = new FleetCount(plane);
    const store = storeOf(100);
    store.lat[0] = 0;
    store.lng[0] = 0;
    const count = (filter: FleetFilter) => {
      fleet.begin(300, filter, store.slots);
      fleet.proceed(store, 100);
      return sum(fleet.now);
    };
    expect(count(everyone)).toBe(99);
    expect(count({ ...everyone, hiddenTypes: new Set(["truck"]) })).toBe(49);
    const hidden = { id: "f1" } as Fleet;
    const fleets = new Map(["v2", "v4"].map((id) => [id, hidden]));
    expect(count({ ...everyone, fleets, hiddenFleets: new Set(["f1"]) })).toBe(97);
    expect(count(everyone)).toBe(99);
  });

  it("copes with a fleet that shrinks during a count", () => {
    const fleet = new FleetCount(plane);
    fleet.begin(300, everyone, 100);
    fleet.proceed(storeOf(100), 60);
    expect(fleet.proceed(storeOf(40), 60)).toBe(true);
    expect(sum(fleet.now)).toBe(60);
  });
});
