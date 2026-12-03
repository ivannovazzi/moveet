import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import type { Layer } from "@deck.gl/core";
import type { StartPointDraft } from "@/hooks/useStartPoints";

const { registeredLayers } = vi.hoisted(() => ({
  registeredLayers: new Map<string, unknown[]>(),
}));

vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: unknown[]) => {
    registeredLayers.set(id, layers);
  },
}));

import StartPointsLayer, { START_POINTS_LAYER_ID, offsetAlongBearing } from "./StartPointsLayer";

function point(overrides: Partial<StartPointDraft> = {}): StartPointDraft {
  return { key: "sp1", all: true, position: [-1.29, 36.82], ...overrides };
}

function renderLayer(
  points: StartPointDraft[],
  selectedKey: string | null = null,
  onSelect?: (k: string) => void
) {
  registeredLayers.clear();
  render(<StartPointsLayer points={points} selectedKey={selectedKey} onSelect={onSelect} />);
  return (registeredLayers.get(START_POINTS_LAYER_ID) ?? []) as Layer[];
}

const ids = (layers: Layer[]) => layers.map((l) => l.id.replace(`${START_POINTS_LAYER_ID}-`, ""));
const byId = (layers: Layer[], suffix: string) =>
  layers.find((l) => l.id === `${START_POINTS_LAYER_ID}-${suffix}`);

beforeEach(() => registeredLayers.clear());

describe("StartPointsLayer", () => {
  it("draws nothing without points", () => {
    expect(renderLayer([])).toEqual([]);
  });

  it("draws the spread disc in metres, the point, its number, heading and destination", () => {
    const layers = renderLayer([
      point({ spreadMeters: 300, heading: 90, destination: [-1.28, 36.83] }),
    ]);
    expect(ids(layers)).toEqual([
      "spread",
      "routes",
      "destinations",
      "headings",
      "points",
      "labels",
    ]);
    const spread = byId(layers, "spread")!.props as unknown as {
      radiusUnits: string;
      data: { spread: number; position: [number, number] }[];
    };
    expect(spread.radiusUnits).toBe("meters");
    // Positions are [lat, lng] in the draft and [lng, lat] for deck.gl.
    expect(spread.data[0]).toMatchObject({ spread: 300, position: [36.82, -1.29] });
    const labels = byId(layers, "labels")!.props as unknown as { data: { label: string }[] };
    expect(labels.data.map((d) => d.label)).toEqual(["1"]);
  });

  it("skips the disc, arrow and route a point does not have", () => {
    expect(ids(renderLayer([point()]))).toEqual(["spread", "points", "labels"]);
    const spread = byId(renderLayer([point()]), "spread")!.props as unknown as { data: unknown[] };
    expect(spread.data).toEqual([]);
  });

  it("is pickable only when a click may select a point", () => {
    expect(byId(renderLayer([point()]), "points")!.props.pickable).toBe(false);
    const onSelect = vi.fn();
    const points = byId(renderLayer([point()], null, onSelect), "points")!;
    expect(points.props.pickable).toBe(true);
    const onClick = points.props.onClick as (info: { object?: { key: string } }) => boolean;
    expect(onClick({ object: { key: "sp1" } })).toBe(true);
    expect(onSelect).toHaveBeenCalledWith("sp1");
  });

  it("offsets along a compass bearing", () => {
    const [lngN, latN] = offsetAlongBearing([36.82, -1.29], 0, 1113.2);
    expect(lngN).toBeCloseTo(36.82, 6);
    expect(latN).toBeCloseTo(-1.28, 4);
    const [lngE, latE] = offsetAlongBearing([36.82, -1.29], 90, 1000);
    expect(latE).toBeCloseTo(-1.29, 6);
    expect(lngE).toBeGreaterThan(36.82);
  });
});
