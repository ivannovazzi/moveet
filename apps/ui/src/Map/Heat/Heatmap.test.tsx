import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { announceWorldChange } from "@/data/worldChange";
import { anchorSimulatedTime, resetSimulatedTime } from "@/lib/simulatedTime";
import type { RoadNetwork } from "@/types";

const { registered, layers } = vi.hoisted(() => ({
  registered: [] as unknown[][],
  layers: [] as { take: () => void; clear: () => void; follow: () => void }[],
}));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (_id: string, list: unknown[]) => registered.push(list),
}));
vi.mock("./HeatLayer", () => ({
  HeatLayer: class {
    isReady = true;
    take = vi.fn();
    clear = vi.fn();
    follow = vi.fn();
    constructor(readonly props: object) {
      layers.push(this);
    }
  },
}));

import Heatmap from "./Heatmap";

const network = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [10, 45],
          [10.1, 45.1],
        ],
      },
      properties: {},
    },
  ],
} as unknown as RoadNetwork;

const props = {
  network,
  vehicleFleetMap: new Map(),
  hiddenFleetIds: new Set<string>(),
  hiddenVehicleTypes: new Set<never>(),
  vehiclesShown: true,
};

describe("Heatmap", () => {
  let frames: Map<number, FrameRequestCallback>;
  let now: number;
  const run = (ms: number) =>
    act(() => {
      for (const end = now + ms; now < end; ) {
        now += 100;
        const due = [...frames.values()];
        frames.clear();
        for (const frame of due) frame(now);
      }
    });

  beforeEach(() => {
    registered.length = 0;
    layers.length = 0;
    frames = new Map();
    now = 1000;
    let id = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
      frames.set(++id, frame);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    speed(1);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetSimulatedTime();
  });

  function speed(speedMultiplier: number, running = true) {
    anchorSimulatedTime(
      {
        currentTime: new Date(0).toISOString(),
        speedMultiplier,
        hour: 9,
        timeOfDay: "midday",
        timeline: 0,
      },
      running
    );
  }

  it("takes a step a second, and never more than five", () => {
    render(<Heatmap {...props} />);
    run(10_000);
    expect(layers[0].take).toHaveBeenCalledTimes(9);
    vi.mocked(layers[0].take).mockClear();
    speed(60);
    run(10_000);
    expect(layers[0].take).toHaveBeenCalledTimes(50);
  });

  it("does nothing but watch the camera while the simulation stands still", () => {
    speed(60, false);
    render(<Heatmap {...props} />);
    run(5000);
    expect(layers[0].take).not.toHaveBeenCalled();
    expect(layers[0].follow).toHaveBeenCalled();
  });

  it("keeps one layer over renders and starts over with another filter", () => {
    const { rerender } = render(<Heatmap {...props} />);
    vi.mocked(layers[0].clear).mockClear();
    rerender(<Heatmap {...props} vehicleFleetMap={new Map()} />);
    expect(layers[0].clear).not.toHaveBeenCalled();
    rerender(<Heatmap {...props} hiddenFleetIds={new Set(["a"])} />);
    expect(layers[0].clear).toHaveBeenCalledTimes(1);
    expect(layers).toHaveLength(1);
    expect(new Set(registered).size).toBe(1);
  });

  it("starts over with another run", () => {
    render(<Heatmap {...props} />);
    vi.mocked(layers[0].clear).mockClear();
    act(() => announceWorldChange("new-run"));
    expect(layers[0].clear).toHaveBeenCalledTimes(1);
  });

  it("leaves nothing running when it is switched off", () => {
    const { unmount } = render(<Heatmap {...props} />);
    run(500);
    unmount();
    expect(frames.size).toBe(0);
    vi.mocked(layers[0].clear).mockClear();
    announceWorldChange("new-run");
    expect(layers[0].clear).not.toHaveBeenCalled();
  });

  it("says in the legend how far back it goes", () => {
    render(<Heatmap {...props} />);
    speed(60);
    run(2000);
    expect(screen.getByText(/^Traffic, last \d minutes$/)).toBeInTheDocument();
    run(20_000);
    expect(screen.getByText("Traffic, last 10 minutes")).toBeInTheDocument();
    expect(screen.getByText("Low")).toBeInTheDocument();
    expect(screen.getByText("High")).toBeInTheDocument();
  });
});
