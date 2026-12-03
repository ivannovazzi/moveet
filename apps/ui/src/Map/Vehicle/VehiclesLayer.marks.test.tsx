/**
 * Condition marks: a ring for every vehicle under an active condition, and a
 * "P" badge for parked ones. The marks map is read through a ref inside the
 * RAF loop, so a new map must re-publish without restarting the loop, and a
 * run with no marks must add no layers at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import type { VehicleDTO } from "@moveet/shared-types";
import type { Fleet, VehicleType } from "@/types";

const { registeredLayers } = vi.hoisted(() => ({
  registeredLayers: new Map<string, unknown[]>(),
}));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: unknown[]) => {
    registeredLayers.set(id, layers);
  },
}));

vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({
    // Below every mesh threshold: these cases exercise the sprite layer.
    getZoom: () => 13,
    getPitch: () => 0,
    // Degenerate bounds → culling disabled, so every seeded vehicle is kept.
    getBoundingBox: () => [
      [0, 0],
      [0, 0],
    ],
  }),
}));

const { state } = vi.hoisted(() => ({
  state: { store: new Map<string, VehicleDTO>(), version: 0 },
}));
vi.mock("@/hooks/vehicleStore", () => ({
  vehicleStore: {
    getAll: () => state.store,
    getVersion: () => state.version,
  },
}));

import VehiclesLayer from "./VehiclesLayer";
import type { VehicleMark } from "@/lib/conditions";

let rafQueue: FrameRequestCallback[] = [];
let clock = 1000;

function pumpFrames(count = 3) {
  for (let i = 0; i < count; i++) {
    const queued = rafQueue;
    rafQueue = [];
    clock += 100;
    act(() => {
      for (const cb of queued) cb(clock);
    });
  }
}

function seed(ids: string[]) {
  state.store.clear();
  for (const id of ids) {
    state.store.set(id, {
      id,
      name: `Unit ${id}`,
      type: "car" as VehicleType,
      position: [-1.28, 36.82],
      speed: 30,
      heading: 90,
    } as unknown as VehicleDTO);
  }
  state.version++;
}

type LayerLike = { id: string; props: Record<string, unknown> };

function layer(id: string): LayerLike | undefined {
  const layers = (registeredLayers.get("vehicles") ?? []) as LayerLike[];
  return layers.find((l) => l.id === id);
}

function element(marks?: ReadonlyMap<string, VehicleMark>) {
  return (
    <VehiclesLayer
      scale={1.5}
      vehicleFleetMap={new Map<string, Fleet>()}
      hiddenFleetIds={new Set<string>()}
      hiddenVehicleTypes={new Set<VehicleType>()}
      onClick={vi.fn()}
      conditionMarks={marks}
    />
  );
}

beforeEach(() => {
  registeredLayers.clear();
  state.store.clear();
  state.version = 0;
  rafQueue = [];
  clock = 1000;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafQueue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VehiclesLayer condition marks", () => {
  it("adds no mark layers when no vehicle is under a condition", () => {
    seed(["a", "b"]);
    render(element());
    pumpFrames();
    expect(layer("vehicles")).toBeDefined();
    expect(layer("vehicle-condition-ring")).toBeUndefined();
    expect(layer("vehicle-parked-badge")).toBeUndefined();
  });

  it("rings marked vehicles and badges only the parked ones", () => {
    seed(["a", "b", "c"]);
    render(
      element(
        new Map<string, VehicleMark>([
          ["a", 1],
          ["b", 2],
        ])
      )
    );
    pumpFrames();
    const ring = layer("vehicle-condition-ring");
    expect(((ring?.props.data ?? []) as { id: string }[]).map((d) => d.id).sort()).toEqual([
      "a",
      "b",
    ]);
    const badge = layer("vehicle-parked-badge");
    expect(((badge?.props.data ?? []) as { id: string }[]).map((d) => d.id)).toEqual(["b"]);
  });

  it("re-publishes when the marks change, with no new vehicle data", () => {
    seed(["a", "b"]);
    const { rerender } = render(element(new Map<string, VehicleMark>([["a", 1]])));
    pumpFrames();
    expect(((layer("vehicle-condition-ring")?.props.data ?? []) as unknown[]).length).toBe(1);

    rerender(
      element(
        new Map<string, VehicleMark>([
          ["a", 1],
          ["b", 1],
        ])
      )
    );
    pumpFrames();
    expect(((layer("vehicle-condition-ring")?.props.data ?? []) as unknown[]).length).toBe(2);

    rerender(element(new Map()));
    pumpFrames();
    expect(layer("vehicle-condition-ring")).toBeUndefined();
  });
});
