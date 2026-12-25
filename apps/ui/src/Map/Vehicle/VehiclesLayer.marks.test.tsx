/**
 * Condition marks: a ring for every vehicle under an active condition, and a
 * "P" badge for parked ones. The marks map is read through a ref inside the
 * RAF loop, so a new map must re-publish without restarting the loop, and a
 * run with no marks must add no layers at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import type { Fleet, VehicleType } from "@/types";

const { registeredLayers } = vi.hoisted(() => ({
  registeredLayers: new Map<string, unknown[]>(),
}));
vi.mock("@/components/Map/hooks/useDeckLayers", () => {
  const publish = (layers: unknown[]) => registeredLayers.set("vehicles", layers);
  return { useLayerPublisher: () => publish };
});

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

import { vehicleStore } from "@/hooks/vehicleStore";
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
  vehicleStore.replace(
    ids.map((id) => ({
      id,
      name: `Unit ${id}`,
      type: "car",
      position: [-1.28, 36.82],
      speed: 30,
      heading: 90,
    }))
  );
}

type LayerLike = { id: string; props: Record<string, unknown> };

function layer(id: string): LayerLike | undefined {
  const layers = (registeredLayers.get("vehicles") ?? []) as LayerLike[];
  return layers.find((l) => l.id === id);
}

function element(marks?: ReadonlyMap<string, VehicleMark>, dispatchIds?: ReadonlySet<string>) {
  return (
    <VehiclesLayer
      vehicleFleetMap={new Map<string, Fleet>()}
      hiddenFleetIds={new Set<string>()}
      hiddenVehicleTypes={new Set<VehicleType>()}
      onClick={vi.fn()}
      conditionMarks={marks}
      dispatchIds={dispatchIds}
    />
  );
}

beforeEach(() => {
  registeredLayers.clear();
  vehicleStore.replace([]);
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

describe("VehiclesLayer dispatch rings", () => {
  const ringed = () =>
    ((layer("vehicle-dispatch-ring")?.props.data ?? []) as { id: string }[]).map((d) => d.id);

  it("rings the vehicles picked for a dispatch, and follows the picks", () => {
    seed(["a", "b", "c"]);
    const { rerender } = render(element(undefined, new Set()));
    pumpFrames();
    expect(layer("vehicle-dispatch-ring")).toBeUndefined();

    rerender(element(undefined, new Set(["a", "c"])));
    pumpFrames();
    expect(ringed().sort()).toEqual(["a", "c"]);

    rerender(element(undefined, new Set(["c"])));
    pumpFrames();
    expect(ringed()).toEqual(["c"]);

    rerender(element());
    pumpFrames();
    expect(layer("vehicle-dispatch-ring")).toBeUndefined();
  });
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
