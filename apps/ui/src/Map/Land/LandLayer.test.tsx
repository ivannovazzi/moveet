import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

// jsdom has no WebGL, so these assert on the constructed layer props.
const { registered, view } = vi.hoisted(() => ({
  registered: new Map<string, unknown[]>(),
  view: { zoom: 14 },
}));
vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: unknown[]) => void registered.set(id, layers),
}));
vi.mock("@/components/Map/hooks", () => ({ useMapContext: () => ({ viewport: view }) }));

import { handleMapStatus, resetMapRevision } from "@/data/mapRevision";
import type { MapStatusPayload } from "@/utils/wsTypes";
import LandLayer from "./LandLayer";

interface LayerLike {
  id: string;
  props: { data: { kind: string }[]; parameters: unknown };
}
const layers = () => (registered.get("land") ?? []) as LayerLike[];
const kinds = (id: string) =>
  layers()
    .find((l) => l.id === id)
    ?.props.data.map((d) => d.kind);

const area = (kind: string) => ({
  properties: { kind },
  geometry: { type: "Polygon", coordinates: [[]] },
});
const line = (kind: string) => ({
  properties: { kind },
  geometry: { type: "LineString", coordinates: [] },
});

const fetchMock = vi.fn();
const answer = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValue({ ok: status === 200, status, json: async () => body });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  registered.clear();
  resetMapRevision();
  view.zoom = 14;
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("LandLayer", () => {
  it("draws the areas in the order they come in, and the lines apart", async () => {
    answer({
      features: [area("park"), area("water"), area("lava"), line("stream"), line("river")],
    });
    render(<LandLayer />);
    await waitFor(() => expect(kinds("land-areas")).toEqual(["park", "water"]));
    expect(kinds("land-lines")).toEqual(["stream", "river"]);
    for (const layer of layers()) {
      expect(layer.props.parameters).toEqual({ depthWriteEnabled: false });
    }
  });

  it("leaves the streams out from far away", async () => {
    view.zoom = 11;
    answer({ features: [line("stream"), line("river")] });
    render(<LandLayer />);
    await waitFor(() => expect(kinds("land-lines")).toEqual(["river"]));
  });

  it.each([
    ["a map without ground data", { type: "FeatureCollection", features: [] }, 200],
    ["a simulator that does not know the route", { error: "Not found" }, 404],
  ])("draws nothing for %s", async (_name, body, status) => {
    answer(body, status);
    render(<LandLayer />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => {});
    expect(layers()).toEqual([]);
  });

  it("loads the ground when the open map is given one, once", async () => {
    const active = (hasLand: boolean) =>
      ({ status: "active", map: { id: "a", hasLand } }) as MapStatusPayload;
    handleMapStatus(active(false));
    answer({ features: [] });
    render(<LandLayer />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    answer({ features: [area("park")] });
    act(() => void handleMapStatus(active(true)));
    await waitFor(() => expect(kinds("land-areas")).toEqual(["park"]));
    // The simulator describes the map again on every reconnect.
    act(() => void handleMapStatus(active(true)));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("loads the ground of the new map when the simulator switches", async () => {
    const active = (id: string) => ({ status: "active", map: { id } }) as MapStatusPayload;
    handleMapStatus(active("a"));
    answer({ features: [area("park")] });
    render(<LandLayer />);
    await waitFor(() => expect(kinds("land-areas")).toEqual(["park"]));
    answer({ features: [area("water")] });
    act(() => void handleMapStatus(active("b")));
    await waitFor(() => expect(kinds("land-areas")).toEqual(["water"]));
  });
});
