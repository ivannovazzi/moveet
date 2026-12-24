/**
 * The 3D (mesh) half of the vehicle hot path.
 *
 * Same approach as the density test: drive the RAF loop by hand and assert on
 * the constructed layer props, since jsdom has neither a compositor nor WebGL.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import { drawnVehicles, type DrawnVehicle } from "@/test/vehicleLayers";
import type { LaneOffset } from "@moveet/shared-types";
import type { Fleet, VehicleType } from "@/types";

// ── Capture registered layers ──────────────────────────────────────
const { registeredLayers } = vi.hoisted(() => ({
  registeredLayers: new Map<string, unknown[]>(),
}));
vi.mock("@/components/Map/hooks/useDeckLayers", () => {
  const publish = (layers: unknown[]) => registeredLayers.set("vehicles", layers);
  return { useLayerPublisher: () => publish };
});

// ── Mock viewport ──────────────────────────────────────────────────
const { ctx } = vi.hoisted(() => ({ ctx: { zoom: 16, pitch: 0 } }));
vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({
    getZoom: () => ctx.zoom,
    getPitch: () => ctx.pitch,
    // Degenerate bounds → viewport culling disabled (and latitude 0, which the
    // mesh sizing assertions below take as given).
    getBoundingBox: () => [
      [0, 0],
      [0, 0],
    ],
  }),
}));

import { WebMercatorViewport } from "@deck.gl/core";
import { vehicleStore } from "@/hooks/vehicleStore";
import VehiclesLayer, { MESH_PAINTS } from "./VehiclesLayer";
import type { BinaryData } from "./vehicleInstances";
import { MESH_REFERENCE_LENGTH_M } from "./vehicleMeshes";
import {
  MESH_MIN_PITCH_DEG,
  MESH_PITCHED_MIN_ZOOM,
  MESH_TOP_DOWN_MIN_ZOOM,
  MESH_ZOOM_HYSTERESIS,
} from "./vehicleRenderMode";

/** Comfortably past the pitch threshold. */
const PITCHED = MESH_MIN_PITCH_DEG + 25;
/** Below every mesh threshold, hysteresis included. */
const SPRITE_ZOOM = MESH_PITCHED_MIN_ZOOM - 2;

// ── RAF driver ─────────────────────────────────────────────────────
let rafQueue: FrameRequestCallback[] = [];
let clock = 1000;

function pumpFrames(count = 3) {
  for (let i = 0; i < count; i++) {
    const queued = rafQueue;
    rafQueue = [];
    clock += 100; // comfortably past the ~60fps publish gate
    act(() => {
      for (const cb of queued) cb(clock);
    });
  }
}

interface Seed {
  id: string;
  type?: string;
  heading?: number;
  speed?: number;
  laneOffset?: LaneOffset;
}

function seed(vehicles: Seed[]) {
  vehicleStore.replace(
    vehicles.map((v, i) => ({
      id: v.id,
      name: v.id,
      type: v.type as VehicleType,
      position: [-1.28 + i * 0.001, 36.82],
      speed: v.speed ?? 30,
      heading: v.heading ?? 0,
      laneOffset: v.laneOffset,
    }))
  );
}

function renderLayer(props: { selectable?: boolean; selectedId?: string } = {}) {
  const onClick = vi.fn();
  render(
    <VehiclesLayer
      vehicleFleetMap={new Map<string, Fleet>()}
      hiddenFleetIds={new Set<string>()}
      hiddenVehicleTypes={new Set<VehicleType>()}
      onClick={onClick}
      selectable={props.selectable}
      selectedId={props.selectedId}
    />
  );
  return onClick;
}

type LayerLike = { id: string; props: Record<string, unknown> };

function layers(): LayerLike[] {
  return (registeredLayers.get("vehicles") ?? []) as LayerLike[];
}

function layerById(id: string): LayerLike | undefined {
  return layers().find((l) => l.id === id);
}

function meshLayers(): LayerLike[] {
  return layers().filter((l) => l.id.startsWith("vehicles-mesh-"));
}

function binaryData(id: string): BinaryData {
  return (layerById(id) as LayerLike).props.data as BinaryData;
}

function meshData(type: string): DrawnVehicle[] {
  return drawnVehicles(layers(), `vehicles-mesh-${type}`);
}

beforeEach(() => {
  registeredLayers.clear();
  vehicleStore.replace([]);
  rafQueue = [];
  clock = 1000;
  ctx.zoom = MESH_TOP_DOWN_MIN_ZOOM;
  ctx.pitch = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafQueue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VehiclesLayer 3D meshes", () => {
  describe("the zoom and pitch gate", () => {
    it("draws sprites top-down below the top-down zoom", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_TOP_DOWN_MIN_ZOOM - 1;
      renderLayer();
      pumpFrames();

      expect(layerById("vehicles")).toBeDefined();
      expect(meshLayers()).toHaveLength(0);
    });

    it("draws meshes top-down at the top-down zoom", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_TOP_DOWN_MIN_ZOOM;
      renderLayer();
      pumpFrames();

      expect(layerById("vehicles")).toBeUndefined();
      expect(meshLayers()).toHaveLength(1);
      expect(meshData("car")).toHaveLength(1);
    });

    it("draws meshes at the pitched zoom once the camera leans", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_PITCHED_MIN_ZOOM;
      ctx.pitch = PITCHED;
      renderLayer();
      pumpFrames();

      expect(layerById("vehicles")).toBeUndefined();
      expect(meshLayers()).toHaveLength(1);
    });

    it("swaps on a pitch change alone, with zoom and viewport unchanged", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_PITCHED_MIN_ZOOM;
      renderLayer();
      pumpFrames();
      expect(meshLayers()).toHaveLength(0);

      ctx.pitch = PITCHED;
      pumpFrames();
      expect(meshLayers()).toHaveLength(1);

      ctx.pitch = 0;
      pumpFrames();
      expect(meshLayers()).toHaveLength(0);
    });

    it("holds meshes inside the hysteresis band, then lets go past it", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_PITCHED_MIN_ZOOM;
      ctx.pitch = PITCHED;
      renderLayer();
      pumpFrames();
      expect(meshLayers()).toHaveLength(1);

      ctx.zoom = MESH_PITCHED_MIN_ZOOM - MESH_ZOOM_HYSTERESIS / 2;
      pumpFrames();
      expect(meshLayers()).toHaveLength(1);

      ctx.zoom = MESH_PITCHED_MIN_ZOOM - MESH_ZOOM_HYSTERESIS - 0.1;
      pumpFrames();
      expect(meshLayers()).toHaveLength(0);
    });

    it("swaps back to sprites when the user zooms out", () => {
      seed([{ id: "v1", type: "car" }]);
      renderLayer();
      pumpFrames();
      expect(meshLayers()).toHaveLength(1);

      ctx.zoom = SPRITE_ZOOM;
      pumpFrames();
      expect(meshLayers()).toHaveLength(0);
      expect(drawnVehicles(layers())).toHaveLength(1);
    });

    it("keeps the selection ring and halo in both representations", () => {
      seed([{ id: "v1", type: "car" }]);
      renderLayer();
      pumpFrames();
      expect(layerById("vehicle-selection-halo")).toBeDefined();
      expect(layerById("vehicle-highlight-ring")).toBeDefined();

      ctx.zoom = SPRITE_ZOOM;
      pumpFrames();
      expect(layerById("vehicle-selection-halo")).toBeDefined();
      expect(layerById("vehicle-highlight-ring")).toBeDefined();
    });
  });

  describe("selection ring", () => {
    function selectedRingRadius(): number {
      const { props } = layerById("vehicle-highlight-ring") as LayerLike;
      const getRadius = props.getRadius as (d: unknown) => number;
      return getRadius((props.data as unknown[])[0]);
    }

    it("keeps its size when a sprite gives way to the mesh", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_PITCHED_MIN_ZOOM;
      renderLayer({ selectedId: "v1" });
      pumpFrames();
      const spriteRing = selectedRingRadius();

      ctx.pitch = PITCHED;
      pumpFrames();
      expect(meshLayers()).toHaveLength(1);
      expect(selectedRingRadius()).toBeCloseTo(spriteRing, 5);
    });

    it("grows with the mesh once that is at its true size", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_TOP_DOWN_MIN_ZOOM;
      renderLayer({ selectedId: "v1" });
      pumpFrames();
      const near = selectedRingRadius();

      ctx.zoom = MESH_TOP_DOWN_MIN_ZOOM + 3;
      pumpFrames();
      expect(selectedRingRadius()).toBeGreaterThan(near);
    });
  });

  describe("sprite mode", () => {
    it("skips the mesh-only per-vehicle work", () => {
      seed([
        { id: "a", type: "car", heading: 10 },
        { id: "b", type: "bus", heading: 200 },
      ]);
      ctx.zoom = SPRITE_ZOOM;
      renderLayer();
      pumpFrames();

      expect(drawnVehicles(layers())).toHaveLength(2);
      const { attributes } = binaryData("vehicles");
      expect(Object.keys(attributes)).not.toContain("instanceModelMatrix");
      // White, not the neutral paint a mesh would get.
      expect(drawnVehicles(layers()).map((d) => d.color)).toEqual([
        [255, 255, 255, 255],
        [255, 255, 255, 255],
      ]);
    });
  });

  describe("bucketing", () => {
    it("draws one layer per vehicle type present, and none for absent types", () => {
      seed([
        { id: "a", type: "car" },
        { id: "b", type: "car" },
        { id: "c", type: "bus" },
      ]);
      renderLayer();
      pumpFrames();

      expect(
        meshLayers()
          .map((l) => l.id)
          .sort()
      ).toEqual(["vehicles-mesh-bus", "vehicles-mesh-car"]);
      expect(meshData("car").map((d) => d.id)).toEqual(["a", "b"]);
      expect(meshData("bus").map((d) => d.id)).toEqual(["c"]);
    });

    it("gives every type its own mesh geometry", () => {
      seed([
        { id: "a", type: "car" },
        { id: "b", type: "truck" },
      ]);
      renderLayer();
      pumpFrames();

      const car = layerById("vehicles-mesh-car")?.props.mesh;
      const truck = layerById("vehicles-mesh-truck")?.props.mesh;
      expect(car).toBeDefined();
      expect(truck).toBeDefined();
      expect(car).not.toBe(truck);
    });

    it("falls an unknown type back to the car bucket", () => {
      seed([{ id: "a", type: "hovercraft" }]);
      renderLayer();
      pumpFrames();

      expect(meshData("car").map((d) => d.id)).toEqual(["a"]);
    });
  });

  describe("orientation", () => {
    it("yaws by the negated compass heading, level in pitch and roll", () => {
      seed([{ id: "v1", type: "car", heading: 90 }]);
      renderLayer();
      pumpFrames();

      const { attributes } = binaryData("vehicles-mesh-car");
      // A quarter turn clockwise about the vertical axis, in columns: x to -y,
      // y to x, z untouched, no offset.
      const expected = [0, -1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0];
      const matrix = [...attributes.instanceModelMatrix.value];
      expect(matrix).toHaveLength(expected.length);
      matrix.forEach((value, i) => expect(value).toBeCloseTo(expected[i], 6));
      expect(meshData("car")[0].angle).toBeCloseTo(-90, 6);
    });

    it("matches the sprite rotation it replaces", () => {
      // The two representations must agree, or a vehicle spins on the swap.
      seed([{ id: "v1", type: "car", heading: 215 }]);
      renderLayer();
      pumpFrames();
      const meshYaw = meshData("car")[0].angle;

      ctx.zoom = SPRITE_ZOOM;
      pumpFrames();
      const spriteAngle = drawnVehicles(layers())[0].angle;

      // One digit short of exact: the yaw comes back out of a 32-bit matrix.
      expect(meshYaw).toBeCloseTo(spriteAngle, 5);
    });
  });

  describe("colour", () => {
    it("mixes the fleet colour towards a neutral paint", () => {
      // Saturated bodies read as markers shaped like cars rather than as cars.
      // (Under jsdom resolveMapColor falls back to a mid grey, so this asserts
      // the channels stay neutral rather than a particular hue.)
      seed([{ id: "v1", type: "bus" }]);
      renderLayer();
      pumpFrames();

      const [r, g, b] = meshData("bus")[0].color;
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(40);
    });

    it("dims a near-idle vehicle instead of making it translucent", () => {
      // A semi-transparent solid blends its own back faces over its front ones.
      seed([
        { id: "moving", type: "car", speed: 30 },
        { id: "idle", type: "car", speed: 0 },
      ]);
      renderLayer();
      pumpFrames();

      const [moving, idle] = meshData("car");
      expect(moving.color[3]).toBe(255);
      // One short of it tells the shader to light the brake lamps.
      expect(idle.color[3]).toBe(254);
      expect(idle.color[0]).toBeLessThan(moving.color[0]);
    });

    it("finishes vehicles in more than one paint", () => {
      const ids = Array.from({ length: 24 }, (_, i) => ({ id: `v${i}`, type: "car" }));
      seed(ids);
      renderLayer();
      pumpFrames();

      const distinct = new Set(meshData("car").map((d) => d.color.join(",")));
      expect(distinct.size).toBeGreaterThan(1);
    });

    it("paints a large fleet in only a handful of colours", () => {
      const ids = Array.from({ length: 200 }, (_, i) => ({ id: `v${i}`, type: "car" }));
      seed(ids);
      renderLayer();
      pumpFrames();

      // One fleet colour x one idle state x the paint palette.
      const colors = new Set(meshData("car").map((d) => d.color.join(",")));
      expect(colors.size).toBeLessThanOrEqual(MESH_PAINTS.length);
    });

    it("gives a vehicle the same paint on every publish", () => {
      seed([{ id: "steady", type: "car" }]);
      renderLayer();
      pumpFrames();
      const first = meshData("car")[0].color;

      seed([{ id: "steady", type: "car" }]);
      pumpFrames();
      expect(meshData("car")[0].color).toEqual(first);
    });
  });

  describe("sizing", () => {
    /** Ground resolution at the mocked latitude 0. */
    const metersPerPixel = (zoom: number) =>
      new WebMercatorViewport({ width: 1, height: 1, longitude: 0, latitude: 0, zoom })
        .metersPerPixel;

    function scaleAt(zoom: number, vehicles: Seed[] = [{ id: "v1", type: "car" }]): number {
      seed(vehicles);
      ctx.zoom = zoom;
      ctx.pitch = PITCHED;
      renderLayer();
      pumpFrames();
      return meshData("car")[0].size;
    }

    it("draws vehicles at true scale once they are big enough to see", () => {
      expect(scaleAt(20)).toBeCloseTo(1, 5);
    });

    it("never shrinks a vehicle below true scale", () => {
      for (const zoom of [16, 18, 20, 22]) {
        expect(scaleAt(zoom)).toBeGreaterThanOrEqual(0.9999);
      }
    });

    it("draws them larger than life where true scale would be a speck", () => {
      const zoom = MESH_PITCHED_MIN_ZOOM;
      const scale = scaleAt(zoom);
      expect(scale).toBeGreaterThan(1);
      const onScreenPx = (scale * MESH_REFERENCE_LENGTH_M) / metersPerPixel(zoom);
      expect(onScreenPx).toBeGreaterThan(10);
      expect(onScreenPx).toBeLessThan(24);
    });

    it("covers less ground the further in the camera goes", () => {
      expect(scaleAt(17)).toBeLessThan(scaleAt(16));
    });

    it("draws a vehicle whose lane is known where the simulator says, at true scale", () => {
      seed([{ id: "v1", type: "car", heading: 0, laneOffset: [3, -7, 0] }]);
      ctx.zoom = 20;
      renderLayer();
      pumpFrames();
      const [lng, lat] = meshData("car")[0].position;
      expect((lat + 1.28) * 111_320).toBeCloseTo(-7, 0);
      expect((lng - 36.82) * 111_320).toBeCloseTo(3, 0);
    });

    it("draws the body behind the reported position, which is the front bumper", () => {
      seed([{ id: "v1", type: "car", heading: 0 }]);
      ctx.zoom = 20;
      renderLayer();
      pumpFrames();
      const [, lat] = meshData("car")[0].position;
      const behind = (-1.28 - lat) * 111_320;
      expect(behind).toBeCloseTo(MESH_REFERENCE_LENGTH_M / 2, 1);
    });
  });

  describe("the change between representations", () => {
    it("draws both while one fades into the other, then only the new one", () => {
      seed([{ id: "v1", type: "car" }]);
      ctx.zoom = MESH_TOP_DOWN_MIN_ZOOM - 1;
      renderLayer();
      pumpFrames();

      ctx.zoom = MESH_TOP_DOWN_MIN_ZOOM;
      pumpFrames(2);
      expect(layerById("vehicles")).toBeDefined();
      expect(meshLayers()).toHaveLength(1);

      pumpFrames(3);
      expect(layerById("vehicles")).toBeUndefined();
      expect(meshLayers()).toHaveLength(1);
    });
  });

  describe("picking", () => {
    it("selects the vehicle and claims the click", () => {
      seed([{ id: "v1", type: "car" }]);
      const onClick = renderLayer();
      pumpFrames();

      const layer = layerById("vehicles-mesh-car");
      const handler = layer?.props.onClick as (info: { object?: { id: string } }) => unknown;
      expect(handler({ object: { id: "v1" } })).toBe(true);
      expect(onClick).toHaveBeenCalledWith("v1");
    });

    it("falls through when not selectable, so point-picking modes still work", () => {
      seed([{ id: "v1", type: "car" }]);
      const onClick = renderLayer({ selectable: false });
      pumpFrames();

      const layer = layerById("vehicles-mesh-car");
      const handler = layer?.props.onClick as (info: { object?: { id: string } }) => unknown;
      expect(handler({ object: { id: "v1" } })).toBe(false);
      expect(onClick).not.toHaveBeenCalled();
    });

    it("is pickable", () => {
      seed([{ id: "v1", type: "car" }]);
      renderLayer();
      pumpFrames();

      expect(layerById("vehicles-mesh-car")?.props.pickable).toBe(true);
    });
  });
});
