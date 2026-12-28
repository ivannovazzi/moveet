import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Layer } from "@deck.gl/core";
import {
  DeckLayersContext,
  ROADS_ORDER,
  useDeckLayerManager,
  useLayerPublisher,
} from "./useDeckLayers";

/** A stand-in for a deck.gl layer — the manager only ever moves references. */
const layer = (id: string) => ({ id }) as unknown as Layer;

const ids = (layers: Layer[]) => layers.map((l) => l.id);

/** The manager coalesces into a microtask, so a flush has to be awaited. */
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("useDeckLayerManager", () => {
  it("splits registrations around the road network", async () => {
    const { result } = renderHook(() => useDeckLayerManager());

    act(() => {
      result.current.contextValue.registerLayers("ground", [layer("ground")], 1);
      result.current.contextValue.registerLayers("vehicles", [layer("vehicles")], 70);
    });
    await flush();

    expect(ids(result.current.registeredLayers.under)).toEqual(["ground"]);
    expect(ids(result.current.registeredLayers.over)).toEqual(["vehicles"]);
  });

  it("puts a layer registered exactly at the roads' order over them", async () => {
    const { result } = renderHook(() => useDeckLayerManager());

    act(() => {
      result.current.contextValue.registerLayers("edge", [layer("edge")], ROADS_ORDER);
    });
    await flush();

    expect(ids(result.current.registeredLayers.under)).toEqual([]);
    expect(ids(result.current.registeredLayers.over)).toEqual(["edge"]);
  });

  it("lays heat zones under the roads, and signals over the vehicles that wait at them", async () => {
    const { result } = renderHook(() => useDeckLayerManager());

    act(() => {
      for (const id of ["traffic-signals", "vehicles", "road-names", "traffic-overlay"]) {
        result.current.contextValue.registerLayers(id, [layer(id)]);
      }
      result.current.contextValue.registerLayers("traffic-zones", [layer("traffic-zones")]);
    });
    await flush();

    expect(ids(result.current.registeredLayers.under)).toEqual(["traffic-zones"]);
    expect(ids(result.current.registeredLayers.over)).toEqual([
      "traffic-overlay",
      "road-names",
      "vehicles",
      "traffic-signals",
    ]);
  });

  it("lays the names of geofences over the lines that cross them, under the vehicles", async () => {
    const { result } = renderHook(() => useDeckLayerManager());

    act(() => {
      for (const id of [
        "geofence-labels",
        "vehicles",
        "directions",
        "traffic-overlay",
        "geofences",
      ]) {
        result.current.contextValue.registerLayers(id, [layer(id)]);
      }
    });
    await flush();

    expect(ids(result.current.registeredLayers.over)).toEqual([
      "geofences",
      "traffic-overlay",
      "directions",
      "geofence-labels",
      "vehicles",
    ]);
  });

  it("keeps each band sorted by order, not by registration sequence", async () => {
    const { result } = renderHook(() => useDeckLayerManager());

    act(() => {
      result.current.contextValue.registerLayers("vehicles", [layer("vehicles")], 70);
      result.current.contextValue.registerLayers("heatmap", [layer("heatmap")], 40);
      result.current.contextValue.registerLayers("ground", [layer("ground")], 1);
    });
    await flush();

    expect(ids(result.current.registeredLayers.over)).toEqual(["heatmap", "vehicles"]);
    expect(ids(result.current.registeredLayers.under)).toEqual(["ground"]);
  });

  it("falls back to the id's default order when none is passed", async () => {
    const { result } = renderHook(() => useDeckLayerManager());

    act(() => {
      result.current.contextValue.registerLayers("ground", [layer("ground")]);
      result.current.contextValue.registerLayers("vehicles", [layer("vehicles")]);
    });
    await flush();

    expect(ids(result.current.registeredLayers.under)).toEqual(["ground"]);
    expect(ids(result.current.registeredLayers.over)).toEqual(["vehicles"]);
  });

  it("drops a band's layers when its owner unregisters", async () => {
    const { result } = renderHook(() => useDeckLayerManager());

    act(() => {
      result.current.contextValue.registerLayers("ground", [layer("ground")], 1);
    });
    await flush();
    act(() => {
      result.current.contextValue.unregisterLayers("ground");
    });
    await flush();

    expect(result.current.registeredLayers.under).toEqual([]);
  });
});

describe("useLayerPublisher", () => {
  function setup(push: () => boolean) {
    let renders = 0;
    const manager = renderHook(() => {
      renders++;
      return useDeckLayerManager();
    });
    manager.result.current.pushRef.current = push;
    const publisher = renderHook(() => useLayerPublisher("vehicles"), {
      wrapper: ({ children }) => (
        <DeckLayersContext.Provider value={manager.result.current.contextValue}>
          {children}
        </DeckLayersContext.Provider>
      ),
    });
    return { manager, publisher, renders: () => renders };
  }

  it("hands layers to deck.gl without a React render", async () => {
    const push = vi.fn(() => true);
    const { manager, publisher, renders } = setup(push);
    const before = renders();
    act(() => publisher.result.current([layer("a")]));
    act(() => publisher.result.current([layer("b")]));
    await flush();
    expect(push).toHaveBeenCalledTimes(2);
    expect(renders()).toBe(before);
    expect(ids(manager.result.current.readLayers().over)).toEqual(["b"]);
  });

  it("is what the next React render shows, not the layers of the last one", async () => {
    const { manager, publisher } = setup(() => true);
    act(() => publisher.result.current([layer("fresh")]));
    act(() => {
      manager.result.current.contextValue.registerLayers("geofences", [layer("geofences")]);
    });
    await flush();
    expect(ids(manager.result.current.registeredLayers.over)).toEqual(["geofences", "fresh"]);
  });

  it("falls back to a render while there is no deck yet", async () => {
    const { manager, publisher } = setup(() => false);
    act(() => publisher.result.current([layer("early")]));
    await flush();
    expect(ids(manager.result.current.registeredLayers.over)).toEqual(["early"]);
  });

  it("takes its layers off the map on unmount", async () => {
    const { manager, publisher } = setup(() => true);
    act(() => publisher.result.current([layer("a")]));
    publisher.unmount();
    await flush();
    expect(manager.result.current.registeredLayers.over).toEqual([]);
  });
});
