/**
 * Density-mode interaction with the vehicle hot path.
 *
 * Drives the RAF loop by hand (jsdom has no compositor) and asserts on the
 * constructed layer props: the IconLayer's `data`, not pixels.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import { drawnVehicles, type DrawnVehicle } from "@/test/vehicleLayers";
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
const { ctx } = vi.hoisted(() => ({ ctx: { zoom: 11 } }));
vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({
    getZoom: () => ctx.zoom,
    getPitch: () => 0,
    // Degenerate bounds → viewport culling disabled, so every vehicle is kept.
    getBoundingBox: () => [
      [0, 0],
      [0, 0],
    ],
  }),
}));

import { vehicleStore } from "@/hooks/vehicleStore";
import VehiclesLayer from "./VehiclesLayer";
import { MESH_PITCHED_MIN_ZOOM } from "./vehicleRenderMode";
import { densityGate } from "./densityGate";
import {
  AUTO_DENSITY_ENTER_VEHICLES,
  DENSITY_MIN_VEHICLES,
  DENSITY_ZOOM_THRESHOLD,
} from "./densityView";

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

/** The seeded vehicles stand about 100 m apart: 3 px at this zoom. */
const PILED_UP_ZOOM = 11;

function seedVehicles(count: number, offset = 0) {
  vehicleStore.replace(
    Array.from({ length: count }, (_, i) => ({
      id: `v${i}`,
      name: `V${i}`,
      type: "car",
      position: [-1.28 + (i % 20) * 0.001 + offset, 36.82 + Math.floor(i / 20) * 0.001],
      speed: 30,
      heading: 90,
    }))
  );
}

interface Props {
  densityMode?: boolean;
}

function renderLayer({ densityMode }: Props = {}) {
  return render(
    <VehiclesLayer
      vehicleFleetMap={new Map<string, Fleet>()}
      hiddenFleetIds={new Set<string>()}
      hiddenVehicleTypes={new Set<VehicleType>()}
      onClick={() => {}}
      densityMode={densityMode}
    />
  );
}

function iconLayerData(): DrawnVehicle[] {
  return drawnVehicles(registeredLayers.get("vehicles") ?? []);
}

beforeEach(() => {
  registeredLayers.clear();
  vehicleStore.replace([]);
  rafQueue = [];
  clock = 1000;
  ctx.zoom = 11;
  densityGate.setCovered(false);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => rafQueue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  // The RAF loop reads performance.now(), not the frame timestamp, so the
  // publish throttle has to be driven off the same fake clock.
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("VehiclesLayer density mode", () => {
  it("publishes sprites normally when density mode is off (hot path unaffected)", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 50);
    // Zoomed out far enough that density WOULD engage if it were enabled.
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 3;
    renderLayer({ densityMode: false });
    pumpFrames();

    expect(iconLayerData()).toHaveLength(DENSITY_MIN_VEHICLES + 50);
  });

  it("publishes sprites normally when the prop is omitted entirely", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 50);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 3;
    renderLayer();
    pumpFrames();

    expect(iconLayerData()).toHaveLength(DENSITY_MIN_VEHICLES + 50);
  });

  it("stands down by itself for a large fleet, once the plate is up, and comes back", () => {
    seedVehicles(AUTO_DENSITY_ENTER_VEHICLES);
    ctx.zoom = PILED_UP_ZOOM;
    const { unmount } = renderLayer();
    pumpFrames();
    expect(densityGate.isEngaged()).toBe(true);
    expect(iconLayerData()).toHaveLength(AUTO_DENSITY_ENTER_VEHICLES);

    densityGate.setCovered(true);
    pumpFrames();
    expect(iconLayerData()).toHaveLength(0);

    ctx.zoom = DENSITY_ZOOM_THRESHOLD;
    pumpFrames();
    expect(densityGate.isEngaged()).toBe(false);
    expect(iconLayerData()).toHaveLength(AUTO_DENSITY_ENTER_VEHICLES);

    ctx.zoom = PILED_UP_ZOOM;
    pumpFrames();
    expect(densityGate.isEngaged()).toBe(true);
    densityGate.setCovered(false);
    unmount(); // the Vehicles layer switched off: nothing left to replace
    expect(densityGate.isEngaged()).toBe(false);
  });

  it("leaves a large fleet alone while its vehicles stand clear of each other", () => {
    seedVehicles(AUTO_DENSITY_ENTER_VEHICLES);
    ctx.zoom = 14.4; // about 34 px apart
    renderLayer();
    pumpFrames();
    expect(densityGate.isEngaged()).toBe(false);
  });

  it("keeps a large fleet as sprites when the user has switched density off", () => {
    seedVehicles(AUTO_DENSITY_ENTER_VEHICLES);
    ctx.zoom = PILED_UP_ZOOM;
    renderLayer({ densityMode: false });
    densityGate.setCovered(true);
    pumpFrames();
    densityGate.setCovered(false);
    expect(iconLayerData()).toHaveLength(AUTO_DENSITY_ENTER_VEHICLES);
  });

  it("suppresses sprites when density mode is on and the view is aggregated", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 50);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 3;
    densityGate.setCovered(true);
    renderLayer({ densityMode: true });
    pumpFrames();

    expect(iconLayerData()).toHaveLength(0);
  });

  it("keeps sprites until the plate that was asked for is on screen", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 50);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 3;
    renderLayer({ densityMode: true });
    pumpFrames();
    expect(iconLayerData()).toHaveLength(DENSITY_MIN_VEHICLES + 50);

    densityGate.setCovered(true);
    pumpFrames();
    expect(iconLayerData()).toHaveLength(0);
  });

  it("keeps sprites at the zoom boundary even with density mode on", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 50);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD; // inclusive on the sprite side
    densityGate.setCovered(true);
    renderLayer({ densityMode: true });
    pumpFrames();

    expect(iconLayerData()).toHaveLength(DENSITY_MIN_VEHICLES + 50);
  });

  it("keeps sprites below the vehicle-count threshold even with density mode on", () => {
    seedVehicles(DENSITY_MIN_VEHICLES - 1);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 3;
    densityGate.setCovered(true);
    renderLayer({ densityMode: true });
    pumpFrames();

    expect(iconLayerData()).toHaveLength(DENSITY_MIN_VEHICLES - 1);
  });

  it("restores sprites when the user zooms back in", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 50);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 3;
    densityGate.setCovered(true);
    renderLayer({ densityMode: true });
    pumpFrames();
    expect(iconLayerData()).toHaveLength(0);

    // Zoomed back in past the density threshold, but still short of the mesh
    // gate, so the sprite layer is what comes back.
    ctx.zoom = MESH_PITCHED_MIN_ZOOM - 1;
    pumpFrames();
    expect(iconLayerData()).toHaveLength(DENSITY_MIN_VEHICLES + 50);
  });

  it("still tracks positions while aggregated, so returning to sprites is up to date", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 50);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 3;
    densityGate.setCovered(true);
    renderLayer({ densityMode: true });
    pumpFrames();
    expect(iconLayerData()).toHaveLength(0);

    // Vehicles keep moving while the hexagon plate is on screen…
    seedVehicles(DENSITY_MIN_VEHICLES + 50, 0.05);
    pumpFrames();

    // …and the sprite field comes back at the new positions, not the old ones.
    // Zoomed back in past the density threshold, but still short of the mesh
    // gate, so the sprite layer is what comes back.
    ctx.zoom = MESH_PITCHED_MIN_ZOOM - 1;
    pumpFrames();
    const data = iconLayerData();
    expect(data).toHaveLength(DENSITY_MIN_VEHICLES + 50);
    expect(data[0].position[1]).toBeCloseTo(-1.23, 2);
  });
});
