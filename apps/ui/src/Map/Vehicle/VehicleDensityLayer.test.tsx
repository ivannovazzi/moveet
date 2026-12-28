import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fleet, RoadNetwork, VehicleType } from "@/types";

const { ctx, layers } = vi.hoisted(() => ({
  ctx: { zoom: 11 },
  layers: [] as {
    props: Record<string, unknown>;
    isCovering: boolean;
    counts: number[];
    radii: number[];
    hide: () => void;
  }[],
}));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({ useRegisterLayers: () => {} }));
vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({ getZoom: () => ctx.zoom }),
}));
vi.mock("./DensityLayer", () => ({
  DensityLayer: class {
    isReady = true;
    isCovering = false;
    /** Vehicles in each count that was shown, and the size of its hexagons. */
    counts: number[] = [];
    radii: number[] = [];
    hide = vi.fn(() => {
      this.isCovering = false;
    });
    constructor(readonly props: Record<string, unknown>) {
      layers.push(this);
    }
    show({ counts, cells, radius }: { counts: Uint32Array; cells: number; radius: number }) {
      this.counts.push(counts.subarray(0, cells).reduce((a, b) => a + b, 0));
      this.radii.push(radius);
    }
  },
}));

import { vehicleStore } from "@/hooks/vehicleStore";
import VehicleDensityLayer from "./VehicleDensityLayer";
import { densityGate } from "./densityGate";
import { DENSITY_MIN_VEHICLES, DENSITY_ZOOM_THRESHOLD, densityColorRange } from "./densityView";

const network = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [36.8, -1.3],
          [36.9, -1.2],
        ],
      },
      properties: {},
    },
  ],
} as unknown as RoadNetwork;

function seedVehicles(count: number, type: VehicleType = "car") {
  vehicleStore.replace(
    Array.from({ length: count }, (_, i) => ({
      id: `v${i}`,
      name: `V${i}`,
      type,
      position: [-1.28 + (i % 20) * 0.001, 36.82 + Math.floor(i / 20) * 0.001],
      speed: 30,
      heading: 90,
    }))
  );
}

interface Overrides {
  vehicleFleetMap?: Map<string, Fleet>;
  hiddenFleetIds?: Set<string>;
  hiddenVehicleTypes?: Set<VehicleType>;
  auto?: boolean;
}

const nothing = { fleets: new Map(), fleetIds: new Set<string>(), types: new Set<VehicleType>() };
const element = (overrides: Overrides = {}) => (
  <VehicleDensityLayer
    network={network}
    vehicleFleetMap={nothing.fleets}
    hiddenFleetIds={nothing.fleetIds}
    hiddenVehicleTypes={nothing.types}
    {...overrides}
  />
);

let frames: Map<number, FrameRequestCallback>;
let now: number;
function run(ms: number) {
  act(() => {
    for (const end = now + ms; now < end; ) {
      now += 100;
      const due = [...frames.values()];
      frames.clear();
      for (const frame of due) frame(now);
    }
  });
}

beforeEach(() => {
  layers.length = 0;
  vehicleStore.replace([]);
  ctx.zoom = 11;
  frames = new Map();
  now = 10_000;
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
    frames.set(++id, frame);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => {
  vi.unstubAllGlobals();
  densityGate.reset();
});

describe("VehicleDensityLayer", () => {
  it("counts the vehicles once a second", () => {
    seedVehicles(DENSITY_MIN_VEHICLES);
    render(element());
    run(100);
    expect(layers[0].counts).toEqual([DENSITY_MIN_VEHICLES]);
    seedVehicles(DENSITY_MIN_VEHICLES + 40);
    run(800);
    expect(layers[0].counts).toHaveLength(1);
    run(300);
    expect(layers[0].counts).toEqual([DENSITY_MIN_VEHICLES, DENSITY_MIN_VEHICLES + 40]);
  });

  it("counts a very large fleet over several frames", () => {
    seedVehicles(25_000);
    render(element());
    run(200);
    expect(layers[0].counts).toHaveLength(0);
    run(100);
    expect(layers[0].counts).toEqual([25_000]);
  });

  it("counts again at once when the hexagons change size, with the same layer", () => {
    seedVehicles(DENSITY_MIN_VEHICLES);
    const { rerender } = render(element());
    run(100);
    ctx.zoom = 11.1;
    run(100);
    expect(layers[0].radii).toHaveLength(1);
    ctx.zoom = 12;
    rerender(element());
    run(100);
    expect(layers[0].radii).toHaveLength(2);
    expect(layers[0].radii[1] / layers[0].radii[0]).toBeCloseTo(0.5, 2);
    expect(layers).toHaveLength(1);
  });

  it("follows the filters at once", () => {
    seedVehicles(DENSITY_MIN_VEHICLES + 10);
    const { rerender } = render(element());
    run(100);
    const fleet = { id: "f1" } as Fleet;
    const vehicleFleetMap = new Map([0, 1, 2, 3, 4].map((i) => [`v${i}`, fleet]));
    rerender(element({ vehicleFleetMap, hiddenFleetIds: new Set(["f1"]) }));
    run(100);
    expect(layers[0].counts).toEqual([DENSITY_MIN_VEHICLES + 10, DENSITY_MIN_VEHICLES + 5]);
    // The filters hide everyone: nothing to draw, although the fleet is large enough.
    rerender(element({ hiddenVehicleTypes: new Set<VehicleType>(["car"]) }));
    run(100);
    expect(layers[0].hide).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("density-legend")).toBeNull();
  });

  it("draws nothing close in or for a small fleet", () => {
    seedVehicles(DENSITY_MIN_VEHICLES);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD;
    render(element());
    run(100);
    expect(layers[0].counts).toHaveLength(0);
    ctx.zoom = DENSITY_ZOOM_THRESHOLD - 0.1;
    run(100);
    expect(layers[0].counts).toHaveLength(1);
    seedVehicles(DENSITY_MIN_VEHICLES - 1);
    run(100);
    expect(layers[0].hide).toHaveBeenCalledTimes(1);
  });

  it("goes by the gate and not by its own thresholds when it is on by itself", () => {
    seedVehicles(5);
    render(element({ auto: true }));
    run(100);
    expect(layers[0].counts).toEqual([5]);
  });

  it("tells the gate when it covers the vehicles, and when it no longer does", () => {
    const isReplacing = () =>
      densityGate.update(true, 11, DENSITY_MIN_VEHICLES, { vehicles: 0, perSpot: 0 });
    seedVehicles(DENSITY_MIN_VEHICLES);
    const { unmount } = render(element());
    run(100);
    expect(isReplacing()).toBe(false); // still fading in
    layers[0].isCovering = true;
    run(100);
    expect(isReplacing()).toBe(true);
    unmount();
    expect(isReplacing()).toBe(false);
    expect(frames.size).toBe(0);
  });
});

describe("VehicleDensityLayer legend", () => {
  it("has the colours, the range and the size of what is drawn", () => {
    // All in one hexagon but for three, a good way off.
    vehicleStore.replace(
      Array.from({ length: DENSITY_MIN_VEHICLES + 3 }, (_, i) => ({
        id: `v${i}`,
        name: "",
        type: "car",
        position: i < 3 ? [-1.21, 36.89] : [-1.29, 36.81],
        speed: 0,
        heading: 0,
      }))
    );
    render(element());
    expect(screen.queryByTestId("density-legend")).toBeNull();
    run(100);
    expect(screen.getByTestId("density-legend")).toHaveAttribute(
      "aria-label",
      "Vehicles per hexagon"
    );
    expect(screen.getByTestId("density-legend")).toHaveTextContent(/hexagons/);
    expect(screen.getByTestId("density-legend-min")).toHaveTextContent("3");
    expect(screen.getByTestId("density-legend-max")).toHaveTextContent(
      String(DENSITY_MIN_VEHICLES)
    );
    expect(layers[0].props.colorRange).toBe(densityColorRange());
    expect(screen.getAllByTestId("density-legend-step")).toHaveLength(densityColorRange().length);

    ctx.zoom = DENSITY_ZOOM_THRESHOLD;
    run(100);
    expect(screen.queryByTestId("density-legend")).toBeNull();
  });
});
