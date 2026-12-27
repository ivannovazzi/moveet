import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RoadNetwork } from "@/types";

const { registered, ctx } = vi.hoisted(() => ({
  registered: { layers: [] as { props: { data: { text: string }[] } }[] },
  ctx: { zoom: 17 },
}));
vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({
    viewport: null,
    getZoom: () => ctx.zoom,
    getBearing: () => 0,
    getBoundingBox: () => [
      [-0.01, -0.01],
      [0.01, 0.01],
    ],
  }),
}));
vi.mock("@/utils/client", () => ({ default: { getSignals: async () => ({ data: null }) } }));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (_id: string, layers: typeof registered.layers) => {
    registered.layers = layers;
  },
}));

import RoadNames, { ROAD_NAMES_MIN_ZOOM } from "./RoadNames";

const NETWORK = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [-0.003, 0],
          [0.003, 0],
        ],
      },
      properties: { name: "Main Street", highway: "primary" },
    },
  ],
} as unknown as RoadNetwork;

const written = () => registered.layers.flatMap(({ props }) => props.data.map((d) => d.text));

beforeEach(() => {
  registered.layers = [];
});

describe("RoadNames", () => {
  it("names the streets in view at street zoom", async () => {
    ctx.zoom = 16;
    render(<RoadNames network={NETWORK} />);
    await waitFor(() => expect(new Set(written())).toEqual(new Set(["Main Street"])));
  });

  it("draws nothing from further out", async () => {
    ctx.zoom = ROAD_NAMES_MIN_ZOOM - 0.5;
    render(<RoadNames network={NETWORK} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(registered.layers).toHaveLength(0);
  });
});
