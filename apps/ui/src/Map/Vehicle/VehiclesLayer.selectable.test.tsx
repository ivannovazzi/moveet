/**
 * Sprite picking vs. modal point-picking.
 *
 * A vehicle pick returns `true` from the IconLayer's `onClick`, which stops
 * DeckGL from firing its map-level `onClick`. That is what makes "click a
 * vehicle to select it" not also clear the selection — but it also means a
 * point-picking mode (placing a job's pickup) would silently lose any click
 * landing on a sprite. `selectable={false}` is the release valve, and these
 * tests hold both halves of that contract.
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
import { MESH_PITCHED_MIN_ZOOM } from "./vehicleRenderMode";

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

function seedVehicle(id = "v1") {
  vehicleStore.replace([
    { id, name: `Unit ${id}`, type: "car", position: [-1.28, 36.82], speed: 30, heading: 90 },
  ]);
}

type LayerLike = { id: string; props: Record<string, unknown> };

function iconLayer(): LayerLike | undefined {
  const layers = (registeredLayers.get("vehicles") ?? []) as LayerLike[];
  return layers.find((l) => l.id === "vehicles");
}

function clickSprite() {
  const layer = iconLayer();
  const onClick = layer?.props.onClick as (info: { object?: { id: string } }) => unknown;
  return onClick({ object: { id: "v1" } });
}

function renderLayer(selectable?: boolean, quiet?: boolean) {
  const onClick = vi.fn();
  render(
    <VehiclesLayer
      vehicleFleetMap={new Map<string, Fleet>()}
      hiddenFleetIds={new Set<string>()}
      hiddenVehicleTypes={new Set<VehicleType>()}
      onClick={onClick}
      selectable={selectable}
      quiet={quiet}
    />
  );
  return onClick;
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

describe("VehiclesLayer sprite selection", () => {
  it("runs below the mesh gate, so every case here is the sprite layer", () => {
    // The mocked getZoom is a literal (vi.mock factories are hoisted above the
    // imports). This guards it against a future change to the threshold.
    expect(13).toBeLessThan(MESH_PITCHED_MIN_ZOOM);
  });

  it("selects the vehicle and claims the click by default", () => {
    seedVehicle();
    const onClick = renderLayer();
    pumpFrames();

    expect(clickSprite()).toBe(true);
    expect(onClick).toHaveBeenCalledWith("v1");
  });

  it("still claims the click when selectable is passed explicitly true", () => {
    seedVehicle();
    const onClick = renderLayer(true);
    pumpFrames();

    expect(clickSprite()).toBe(true);
    expect(onClick).toHaveBeenCalledWith("v1");
  });

  it("neither selects nor claims the click when not selectable", () => {
    seedVehicle();
    const onClick = renderLayer(false);
    pumpFrames();

    // false lets DeckGL fall through to its map-level onClick, so the point
    // still reaches whichever mode is picking coordinates.
    expect(clickSprite()).toBe(false);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("is as easy to hit when vehicles step back", () => {
    seedVehicle();
    renderLayer();
    pumpFrames();
    const drawn = () => {
      const { data, hitGrowth } = (iconLayer() as LayerLike).props as {
        data: { attributes: { instanceSizes: { value: Float32Array } } };
        hitGrowth: number;
      };
      return { size: data.attributes.instanceSizes.value[0], hitGrowth };
    };
    const full = drawn();
    expect(full.hitGrowth).toBe(1);

    renderLayer(true, true);
    pumpFrames();
    const quiet = drawn();
    expect(quiet.size).toBeLessThan(full.size);
    expect(quiet.size * quiet.hitGrowth).toBeCloseTo(full.size, 4);
  });

  it("does not select on a right click", () => {
    seedVehicle();
    const onClick = renderLayer();
    pumpFrames();

    const handler = iconLayer()?.props.onClick as (
      info: { object?: { id: string } },
      event: { srcEvent: { button: number } }
    ) => unknown;
    handler({ object: { id: "v1" } }, { srcEvent: { button: 2 } });
    expect(onClick).not.toHaveBeenCalled();
  });

  it("reports no hovered vehicle while a point is being placed", () => {
    seedVehicle();
    const onHover = vi.fn();
    render(
      <VehiclesLayer
        vehicleFleetMap={new Map<string, Fleet>()}
        hiddenFleetIds={new Set<string>()}
        hiddenVehicleTypes={new Set<VehicleType>()}
        onClick={vi.fn()}
        onHover={onHover}
        selectable={false}
      />
    );
    pumpFrames();

    const hover = iconLayer()?.props.onHover as (info: { object?: { id: string } }) => void;
    hover({ object: { id: "v1" } });
    expect(onHover).toHaveBeenLastCalledWith(undefined);
  });

  it("never claims a click that hit no sprite", () => {
    seedVehicle();
    const onClick = renderLayer();
    pumpFrames();

    const layer = iconLayer();
    const handler = layer?.props.onClick as (info: { object?: { id: string } }) => unknown;
    expect(handler({})).toBe(false);
    expect(onClick).not.toHaveBeenCalled();
  });
});
