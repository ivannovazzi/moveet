import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { TrafficRoad } from "@moveet/shared-types";
import type { Traffic } from "@/hooks/useTraffic";
import type { RoadNetwork } from "@/types";
import type { TrafficLine } from "./trafficRoads";

const { registeredLayers, state } = vi.hoisted(() => ({
  registeredLayers: new Map<string, unknown[]>(),
  state: { traffic: null as unknown, zoom: 16 },
}));

vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: unknown[]) => {
    registeredLayers.set(id, layers);
  },
}));
vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({ getZoom: () => state.zoom }),
}));
vi.mock("@/hooks/useTraffic", () => ({ useTraffic: () => state.traffic }));

import TrafficOverlay from "./TrafficOverlay";

const way = (highway: string, y: number) => ({
  type: "Feature",
  properties: { highway },
  geometry: {
    type: "LineString",
    coordinates: [
      [36.8, y],
      [36.81, y],
      [36.82, y],
    ],
  },
});
const network = {
  type: "FeatureCollection",
  features: [way("primary", -1.28), way("tertiary", -1.29), way("residential", -1.3)],
} as unknown as RoadNetwork;

const traffic = (known: TrafficRoad[], now: TrafficRoad[] = known, ways = 3): Traffic => ({
  ways,
  driveSide: "right",
  known,
  roads: new Map(now.map((road, i) => [String(i), road])),
});

interface LayerLike {
  id: string;
  props: {
    data: TrafficLine[];
    visible: boolean;
    parameters?: unknown;
    getColor: unknown;
    opacity: number;
  };
}
const layers = () => registeredLayers.get("traffic-overlay") as LayerLike[];
const layer = (id: string) => layers().find((each) => each.id === id) as LayerLike;

beforeEach(() => {
  registeredLayers.clear();
  state.traffic = null;
  state.zoom = 16;
});

describe("TrafficOverlay", () => {
  it("draws nothing and explains nothing without traffic", () => {
    render(<TrafficOverlay network={network} />);
    expect(layers()).toEqual([]);
    expect(screen.queryByTestId("traffic-legend")).toBeNull();
  });

  it("draws nothing while the traffic belongs to another network", () => {
    state.traffic = traffic([[0, 0, 2, 3]], undefined, 99);
    render(<TrafficOverlay network={network} />);
    expect(layers()).toEqual([]);
  });

  it("paints slow roads over the free ones, the worst on top", () => {
    state.traffic = traffic([
      [0, 0, 2, 4],
      [0, 2, 0, 1],
      [1, 0, 2, 2],
    ]);
    render(<TrafficOverlay network={network} />);
    const ids = layers().map(({ id }) => id);
    expect(ids.slice(-3)).toEqual([
      "traffic-overlay-edge",
      "traffic-overlay",
      "traffic-overlay-closed",
    ]);
    expect(layer("traffic-overlay").props.data.map(({ level }) => level)).toEqual([2, 4]);
    // Green stays under a slow road, so there is no gap when it turns free again.
    expect(layer("traffic-overlay-free-0").props.data).toHaveLength(2);
  });

  it("steps back while the heatmap is on, the free roads furthest", () => {
    state.traffic = traffic([
      [0, 0, 2, 4],
      [0, 0, 1, 5],
    ]);
    const { rerender } = render(<TrafficOverlay network={network} />);
    expect(layers().every(({ props }) => props.opacity === 1)).toBe(true);
    rerender(<TrafficOverlay network={network} quiet />);
    const slow = layer("traffic-overlay").props.opacity;
    expect(slow).toBeLessThan(1);
    expect(layer("traffic-overlay-free-0").props.opacity).toBeLessThan(slow);
    // Both colours of a closed road, or its bands would come apart.
    expect(layer("traffic-overlay-closed").props.opacity).toBe(slow);
  });

  it("puts bands on what is closed, and on nothing else", () => {
    state.traffic = traffic([
      [0, 0, 2, 4],
      [0, 0, 1, 5],
    ]);
    render(<TrafficOverlay network={network} />);
    expect(layer("traffic-overlay-closed").props.data.map(({ level }) => level)).toEqual([5]);
    const { getColor, data } = layer("traffic-overlay").props;
    const [jam, gap] = data.map(getColor as (line: TrafficLine) => number[]);
    // Nothing shines through, or the road would be black: these lie on a dark edge.
    for (const [, , , alpha] of [jam, gap]) expect(alpha).toBe(255);
  });

  it("leaves the free roads alone when a road changes", () => {
    const known: TrafficRoad[] = [[0, 0, 2, 1]];
    state.traffic = traffic(known);
    const { rerender } = render(<TrafficOverlay network={network} />);
    const before = layer("traffic-overlay-free-0").props.data;
    state.traffic = traffic(known, [[0, 0, 2, 3]]);
    rerender(<TrafficOverlay network={network} />);
    expect(layer("traffic-overlay-free-0").props.data).toBe(before);
    expect(layer("traffic-overlay").props.data).toHaveLength(1);
  });

  it("colours only the big roads from far, small ones only from near", () => {
    state.traffic = traffic([
      [0, 0, 2, 1],
      [1, 0, 2, 2],
      [2, 0, 2, 3],
    ]);
    state.zoom = 11;
    const { rerender } = render(<TrafficOverlay network={network} />);
    expect(layer("traffic-overlay-free-0").props.visible).toBe(true);
    expect(layer("traffic-overlay-free-13").props.visible).toBe(false);
    expect(layer("traffic-overlay").props.data).toEqual([]);
    state.zoom = 13.5;
    rerender(<TrafficOverlay network={network} />);
    expect(layer("traffic-overlay").props.data.map(({ level }) => level)).toEqual([2]);
    state.zoom = 14.5;
    rerender(<TrafficOverlay network={network} />);
    expect(layer("traffic-overlay").props.data.map(({ level }) => level)).toEqual([2, 3]);
  });

  it("never paints a small road green", () => {
    state.traffic = traffic([[2, 0, 2, 3]]);
    render(<TrafficOverlay network={network} />);
    const free = layers().filter(({ id }) => id.startsWith("traffic-overlay-free"));
    expect(free.flatMap(({ props }) => props.data)).toEqual([]);
  });

  it("keeps the layers from fighting in depth when the map is tilted", () => {
    state.traffic = traffic([[0, 0, 2, 3]]);
    render(<TrafficOverlay network={network} />);
    for (const { props } of layers()) {
      expect(props.parameters).toEqual({ depthWriteEnabled: false });
    }
  });

  it("names every level in the legend, best first", () => {
    state.traffic = traffic([[0, 0, 2, 1]]);
    render(<TrafficOverlay network={network} />);
    const legend = screen.getByRole("figure", { name: "Traffic" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((item) => item.textContent)
    ).toEqual(["Free flow", "Slow", "Heavy", "Jammed", "Closed"]);
  });

  it("portals its legend into the legend stack when given a slot", () => {
    const slot = document.createElement("div");
    document.body.appendChild(slot);
    state.traffic = traffic([[0, 0, 2, 1]]);
    render(<TrafficOverlay network={network} legendSlot={{ current: slot }} />);
    expect(slot.querySelector('[data-testid="traffic-legend"]')).not.toBeNull();
    slot.remove();
  });
});
