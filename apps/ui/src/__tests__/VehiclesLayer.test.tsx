import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type React from "react";
import { render, act } from "@testing-library/react";
import type { Fleet } from "@/types";
import { vehicleStore } from "@/hooks/vehicleStore";
import { drawnVehicles, type DrawnVehicle } from "@/test/vehicleLayers";

// ---------------------------------------------------------------------------
// Capture published layers via useLayerPublisher mock
// ---------------------------------------------------------------------------
const { registeredLayers, registerCallCount } = vi.hoisted(() => {
  const registeredLayers = new Map<string, unknown[]>();
  const registerCallCount = { current: 0 };
  return { registeredLayers, registerCallCount };
});

vi.mock("@/components/Map/hooks/useDeckLayers", () => {
  const publish = (layers: unknown[]) => {
    registerCallCount.current++;
    registeredLayers.set("vehicles", layers);
  };
  return { useLayerPublisher: () => publish };
});

// Import AFTER mocks
import VehiclesLayer from "@/Map/Vehicle/VehiclesLayer";
import { DeckMapContext } from "@/components/Map/providers/contexts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeFleetMap(...entries: Array<[string, Partial<Fleet>]>): Map<string, Fleet> {
  const map = new Map<string, Fleet>();
  for (const [vehicleId, partial] of entries) {
    map.set(vehicleId, {
      id: partial.id ?? "fleet-1",
      name: partial.name ?? "Fleet 1",
      color: partial.color ?? "#ff0000",
      source: partial.source ?? "local",
      vehicleIds: partial.vehicleIds ?? [vehicleId],
    });
  }
  return map;
}

const defaultProps = {
  vehicleFleetMap: new Map<string, Fleet>(),
  hiddenFleetIds: new Set<string>(),
  hiddenVehicleTypes: new Set<string>(),
  onClick: vi.fn(),
};

/** A camera at street level, where vehicles are sprites, with no view to cull by. */
const STREET = {
  viewport: null,
  viewState: null,
  getZoom: () => 15,
  getPitch: () => 0,
  project: () => null,
  getBoundingBox: (): [[number, number], [number, number]] => [
    [0, 0],
    [0, 0],
  ],
};
const onStreet = (layer: React.ReactElement) => (
  <DeckMapContext.Provider value={STREET}>{layer}</DeckMapContext.Provider>
);

/** A camera over the city, where vehicles are dots on the very position they report. */
const CITY = { ...STREET, getZoom: () => 11 };

/**
 * Render VehiclesLayer then run one animation frame to trigger the render loop.
 */
function renderAndTick(props: Partial<typeof defaultProps> = {}, camera = STREET) {
  const merged = { ...defaultProps, ...props };
  const result = render(
    <DeckMapContext.Provider value={camera}>
      <VehiclesLayer {...merged} />
    </DeckMapContext.Provider>
  );

  // Run pending effects and advance past the STATE_UPDATE_INTERVAL (16ms) throttle
  act(() => {
    vi.advanceTimersByTime(0);
  });
  act(() => {
    vi.advanceTimersByTime(50); // exceed 16ms throttle → setState fires
  });

  return result;
}

/** What the vehicles IconLayer draws, read back from its binary attributes. */
function getVehiclesLayerData(): DrawnVehicle[] {
  return drawnVehicles(registeredLayers.get("vehicles") ?? []);
}

/** Extract the selection/hover highlight ring layer data. */
function getSelectionRingData(): unknown[] {
  const layers = registeredLayers.get("vehicles") ?? [];
  const selectionLayer = layers.find(
    (l) => (l as { props: { id: string } }).props.id === "vehicle-highlight-ring"
  ) as { props: { data: unknown[] } } | undefined;
  return selectionLayer?.props.data ?? [];
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------
beforeEach(() => {
  vi.useFakeTimers();
  vehicleStore.replace([]);
  defaultProps.onClick.mockClear();
  registeredLayers.clear();
  registerCallCount.current = 0;

  // Stub requestAnimationFrame/cancelAnimationFrame with timer-based versions
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    return setTimeout(() => cb(performance.now()), 16) as unknown as number;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    clearTimeout(id);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("VehiclesLayer (deck.gl)", () => {
  it("returns null (renders no DOM elements)", () => {
    const { container } = render(<VehiclesLayer {...defaultProps} />);
    expect(container.innerHTML).toBe("");
  });

  it("registers layers with id 'vehicles'", () => {
    renderAndTick();
    expect(registeredLayers.has("vehicles")).toBe(true);
  });

  it("registers three layers: selection halo, highlight ring and vehicles", () => {
    vehicleStore.replace([
      {
        id: "v1",
        name: "V1",
        position: [36.82, -1.29],
        speed: 30,
        heading: 90,
      },
    ]);

    renderAndTick();

    const layers = registeredLayers.get("vehicles")!;
    expect(layers.length).toBe(3);

    const ids = layers.map((l) => (l as { props: { id: string } }).props.id);
    expect(ids).toContain("vehicles");
    expect(ids).toContain("vehicle-highlight-ring");
    expect(ids).toContain("vehicle-selection-halo");
  });

  it("produces interpolated data for each vehicle", () => {
    vehicleStore.replace([
      {
        id: "v1",
        name: "V1",
        position: [36.82, -1.29],
        speed: 30,
        heading: 90,
      },
      {
        id: "v2",
        name: "V2",
        position: [36.83, -1.3],
        speed: 40,
        heading: 180,
      },
    ]);

    renderAndTick();

    const data = getVehiclesLayerData();
    expect(data.length).toBe(2);
    expect(data.map((d) => d.id).sort()).toEqual(["v1", "v2"]);
  });

  it("applies fleet colors via the sprite atlas key", () => {
    const fleetMap = makeFleetMap(["v1", { color: "#ff0000" }], ["v2", { color: "#00ff00" }]);

    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
      { id: "v2", name: "V2", position: [36.83, -1.3], speed: 40, heading: 0 },
    ]);

    renderAndTick({ vehicleFleetMap: fleetMap });

    const data = getVehiclesLayerData();
    const v1 = data.find((d) => d.id === "v1")!;
    const v2 = data.find((d) => d.id === "v2")!;

    // Atlas keys encode the (type, color) sprite cell
    expect(v1.icon).toBe("car|#ff0000");
    expect(v2.icon).toBe("car|#00ff00");
  });

  it("uses the default type color when vehicle has no fleet", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);

    renderAndTick();

    const data = getVehiclesLayerData();
    // DEFAULT_FILL "#dcdcdc" for type "car"
    expect(data[0].icon).toBe("car|#dcdcdc");
  });

  it("skips vehicles at origin (0, 0)", () => {
    vehicleStore.replace([{ id: "v1", name: "V1", position: [0, 0], speed: 30, heading: 90 }]);

    renderAndTick();

    const data = getVehiclesLayerData();
    expect(data.length).toBe(0);
  });

  it("skips vehicles in hidden fleets", () => {
    const fleetMap = makeFleetMap(["v1", { id: "fleet-1", color: "#ff0000" }]);
    const hiddenFleetIds = new Set(["fleet-1"]);

    vehicleStore.replace([
      {
        id: "v1",
        name: "V1",
        position: [36.82, -1.29],
        speed: 30,
        heading: 90,
      },
    ]);

    renderAndTick({ vehicleFleetMap: fleetMap, hiddenFleetIds });

    const data = getVehiclesLayerData();
    expect(data.length).toBe(0);
  });

  it("skips vehicles of hidden types", () => {
    vehicleStore.replace([
      {
        id: "v1",
        name: "Car-1",
        type: "car",
        position: [36.82, -1.29],
        speed: 30,
        heading: 90,
      },
      {
        id: "v2",
        name: "Truck-1",
        type: "truck",
        position: [36.83, -1.28],
        speed: 25,
        heading: 45,
      },
    ]);

    renderAndTick({ hiddenVehicleTypes: new Set(["truck"]) });

    const data = getVehiclesLayerData();
    expect(data.length).toBe(1);
    expect(data[0].id).toBe("v1");
  });

  it("marks selected vehicle in interpolated data", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);

    renderAndTick({ selectedId: "v1" });

    const data = getVehiclesLayerData();
    expect(data[0].isSelected).toBe(true);
  });

  it("marks hovered vehicle in interpolated data", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);

    renderAndTick({ hoveredId: "v1" });

    const data = getVehiclesLayerData();
    expect(data[0].isHovered).toBe(true);
  });

  it("populates selection ring data for selected vehicle", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);

    renderAndTick({ selectedId: "v1" });

    const ringData = getSelectionRingData();
    expect(ringData.length).toBe(1);
  });

  it("does not populate selection ring data when no vehicle is selected", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);

    renderAndTick();

    const ringData = getSelectionRingData();
    expect(ringData.length).toBe(0);
  });

  it("does not produce data when no vehicles are in the store", () => {
    vehicleStore.replace([]);
    renderAndTick();

    const data = getVehiclesLayerData();
    expect(data.length).toBe(0);
  });

  it("converts position from [lat, lng] to [lng, lat] for deck.gl", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);

    renderAndTick();

    const data = getVehiclesLayerData();
    // position[0] = lng, position[1] = lat
    // Original: [36.82 (lat), -1.29 (lng)] → deck.gl: [-1.29 (lng), 36.82 (lat)]
    expect(data[0].position[0]).toBeCloseTo(-1.29, 1);
    expect(data[0].position[1]).toBeCloseTo(36.82, 1);
  });

  it("converts compass heading (CW) to deck.gl angle (CCW degrees)", () => {
    vehicleStore.replace([
      {
        id: "v1",
        name: "V1",
        position: [36.82, -1.29],
        speed: 30,
        heading: 90,
      },
    ]);

    renderAndTick();

    const data = getVehiclesLayerData();
    expect(data[0].angle).toBeCloseTo(-90, 5);
  });
});

const at = (lat: number, speed = 30) => ({
  id: "v1",
  name: "V1",
  position: [lat, -1.29] as [number, number],
  speed,
  heading: 0,
});

describe("VehiclesLayer teleport detection", () => {
  /** The latitudes drawn while the last update is played back. */
  function played(): number[] {
    return Array.from({ length: 90 }, () => {
      act(() => {
        vi.advanceTimersByTime(16);
      });
      return getVehiclesLayerData()[0].position[1];
    });
  }

  it("drives through small, plausible position changes", () => {
    vehicleStore.replace([at(36.8205)]);
    renderAndTick({}, CITY);
    act(() => {
      vi.advanceTimersByTime(450);
    });
    // ~11 m in half a second, plausible at 30 km/h.
    vehicleStore.set(at(36.8206));
    const seen = played();
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.filter((lat) => lat > 36.82051 && lat < 36.82059).length).toBeGreaterThan(5);
    expect(seen.at(-1)).toBeCloseTo(36.8206, 6);
  });

  /**
   * A position jump far exceeding `speed × elapsed` is a teleport
   * (dispatch reposition, seek in a replay). It is shown at the destination, and
   * never on the way there.
   */
  it("snaps on large position jumps (teleport)", () => {
    vehicleStore.replace([at(36.82)]);
    renderAndTick({}, CITY);
    vehicleStore.set(at(37.82)); // ~111 km
    const seen = played();
    expect(seen.filter((lat) => lat > 36.821 && lat < 37.819)).toEqual([]);
    expect(seen.at(-1)).toBeCloseTo(37.82, 4);
  });

  /**
   * A stopped vehicle (speed=0) shouldn't be classified as teleporting when it
   * receives a small real-world reposition (e.g. 20 m dispatch nudge). The floor
   * allows small moves to still animate normally.
   */
  it("treats small moves as continuous even at speed=0 (floor)", () => {
    vehicleStore.replace([at(36.8201, 0)]);
    renderAndTick({}, CITY);
    act(() => {
      vi.advanceTimersByTime(450);
    });
    vehicleStore.set(at(36.8202, 0));
    const seen = played();
    expect(seen.filter((lat) => lat > 36.82011 && lat < 36.82019).length).toBeGreaterThan(5);
  });

  /**
   * Bulk replace (as used by onReset / reconnect resync) must not animate surviving
   * vehicles across large distances: the heuristic catches this without needing
   * an explicit lifecycle signal.
   */
  it("snaps surviving vehicles on bulk replace with large deltas", () => {
    vehicleStore.replace([at(36.82)]);
    renderAndTick({}, CITY);
    vehicleStore.replace([at(40)]);
    const seen = played();
    expect(seen.filter((lat) => lat > 36.821 && lat < 39.999)).toEqual([]);
    expect(seen.at(-1)).toBeCloseTo(40, 4);
  });
});

describe("VehiclesLayer pacing", () => {
  it("draws every frame of a 60 Hz display, however late the frames before were handled", () => {
    let frame: FrameRequestCallback = () => {};
    vi.mocked(window.requestAnimationFrame).mockImplementation((cb) => {
      frame = cb;
      return 1;
    });
    let handledAt = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => handledAt);
    render(
      <DeckMapContext.Provider value={CITY}>
        <VehiclesLayer {...defaultProps} />
      </DeckMapContext.Provider>
    );
    const published = [];
    for (let i = 0; i < 20; i++) {
      const shownAt = 1000 + i * 16.7;
      handledAt = shownAt + (i % 2 ? 1 : 8);
      vehicleStore.set({ ...at(36.82 + i * 1e-5) });
      const before = registerCallCount.current;
      frame(shownAt);
      published.push(registerCallCount.current - before);
    }
    expect(published).toEqual(published.map(() => 1));
  });
});

describe("VehiclesLayer viewport culling", () => {
  /** Render inside a map context whose viewport covers central Nairobi. */
  function renderWithViewport(props: Partial<typeof defaultProps> & { selectedId?: string } = {}) {
    const merged = { ...defaultProps, ...props };
    const result = render(
      <DeckMapContext.Provider
        value={{
          viewport: null,
          viewState: null,
          getZoom: () => 15,
          getPitch: () => 0,
          project: () => null,
          // [[west, south], [east, north]]
          getBoundingBox: () => [
            [36.7, -1.4],
            [36.9, -1.2],
          ],
        }}
      >
        <VehiclesLayer {...merged} />
      </DeckMapContext.Provider>
    );

    act(() => {
      vi.advanceTimersByTime(0);
    });
    act(() => {
      vi.advanceTimersByTime(50);
    });

    return result;
  }

  it("culls vehicles far outside the viewport", () => {
    vehicleStore.replace([
      {
        id: "inside",
        name: "In",
        position: [-1.29, 36.82],
        speed: 30,
        heading: 0,
      },
      { id: "outside", name: "Out", position: [10, 50], speed: 30, heading: 0 },
    ]);

    renderWithViewport();

    const data = getVehiclesLayerData();
    expect(data.map((d) => d.id)).toEqual(["inside"]);
  });

  it("keeps vehicles just outside the viewport (margin)", () => {
    vehicleStore.replace([
      // ~0.03° east of the east edge — inside the 25% (0.05°) margin
      {
        id: "near-edge",
        name: "Edge",
        position: [-1.3, 36.93],
        speed: 30,
        heading: 0,
      },
    ]);

    renderWithViewport();

    const data = getVehiclesLayerData();
    expect(data.map((d) => d.id)).toEqual(["near-edge"]);
  });

  it("grows the atlas for a colour that first comes into view while panning", () => {
    const fleets = makeFleetMap(["outside", { color: "#0000ff" }]);
    vehicleStore.replace([
      { id: "inside", name: "In", position: [-1.29, 36.82], speed: 0, heading: 0 },
      { id: "outside", name: "Out", position: [10, 50], speed: 0, heading: 0 },
    ]);
    const { rerender } = renderWithViewport({ vehicleFleetMap: fleets });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    // Same vehicles, same looks, only the camera has moved.
    rerender(
      <DeckMapContext.Provider
        value={{
          viewport: null,
          viewState: null,
          getZoom: () => 15,
          getPitch: () => 0,
          project: () => null,
          getBoundingBox: () => [
            [49, 9],
            [51, 11],
          ],
        }}
      >
        <VehiclesLayer {...defaultProps} vehicleFleetMap={fleets} />
      </DeckMapContext.Provider>
    );
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(getVehiclesLayerData().map((d) => [d.id, d.icon])).toEqual([["outside", "car|#0000ff"]]);
  });

  it("never culls the selected vehicle", () => {
    vehicleStore.replace([
      { id: "outside", name: "Out", position: [10, 50], speed: 30, heading: 0 },
    ]);

    renderWithViewport({ selectedId: "outside" });

    const data = getVehiclesLayerData();
    expect(data.map((d) => d.id)).toEqual(["outside"]);
  });

  it("does not cull when no viewport bounds are available (default context)", () => {
    vehicleStore.replace([
      {
        id: "anywhere",
        name: "Far",
        position: [10, 50],
        speed: 30,
        heading: 0,
      },
    ]);

    renderAndTick();

    const data = getVehiclesLayerData();
    expect(data.map((d) => d.id)).toEqual(["anywhere"]);
  });
});

describe("VehiclesLayer hit testing (deck.gl)", () => {
  it("vehicles layer is pickable for click handling", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);

    renderAndTick();

    const layers = registeredLayers.get("vehicles")!;
    const vehiclesLayer = layers.find(
      (l) => (l as { props: { id: string } }).props.id === "vehicles"
    ) as {
      props: {
        pickable: boolean;
        autoHighlight: boolean;
        onClick: (info: { object?: unknown }) => void;
      };
    };

    expect(vehiclesLayer.props.pickable).toBe(true);
    expect(typeof vehiclesLayer.props.onClick).toBe("function");
    // Hover feedback is the React-driven ring only — autoHighlight would
    // stack a second, GL-side hover treatment on top of it.
    expect(vehiclesLayer.props.autoHighlight).toBe(false);
  });
});

describe("VehiclesLayer binary attributes", () => {
  type Data = {
    length: number;
    attributes: Record<string, { value: { buffer: ArrayBufferLike } }>;
  };
  function published(): Data {
    const layer = registeredLayers
      .get("vehicles")!
      .find((l) => (l as { id: string }).id === "vehicles") as { props: { data: Data } };
    return layer.props.data;
  }
  const at = (lat: number, speed = 30) => ({
    id: "v1",
    name: "V1",
    position: [lat, -1.29] as [number, number],
    speed,
    heading: 0,
  });
  const tick = () =>
    act(() => {
      vi.advanceTimersByTime(50);
    });

  it("rewrites the same buffers and re-uploads only what moved", () => {
    vehicleStore.replace([at(36.82)]);
    renderAndTick();
    const before = published();
    vehicleStore.set(at(36.8201));
    tick();
    const after = published();

    expect(after).not.toBe(before);
    for (const name of ["instancePositions", "instanceAngles"]) {
      // A new description is what makes deck.gl upload; the memory is the same.
      expect(after.attributes[name]).not.toBe(before.attributes[name]);
      expect(after.attributes[name].value.buffer).toBe(before.attributes[name].value.buffer);
    }
    expect(after.attributes.instanceColors).toBe(before.attributes.instanceColors);
    expect(after.attributes.instanceIconDefs).toBe(before.attributes.instanceIconDefs);
  });

  it("re-uploads the looks when a vehicle stops", () => {
    vehicleStore.replace([at(36.82)]);
    renderAndTick();
    const before = published();
    expect(getVehiclesLayerData()[0].color[3]).toBe(255);
    vehicleStore.set(at(36.82, 0));
    tick();
    expect(published().attributes.instanceColors).not.toBe(before.attributes.instanceColors);
    expect(getVehiclesLayerData()[0].color[3]).toBeLessThan(255);
  });

  it("draws a vehicle that is renamed into another type with the new sprite", () => {
    vehicleStore.replace([at(36.82)]);
    renderAndTick();
    vehicleStore.set({ ...at(36.82), type: "bus" });
    tick();
    expect(getVehiclesLayerData()[0].icon).toMatch(/^bus\|/);
  });

  it("names the picked vehicle by its instance index", () => {
    vehicleStore.replace([at(36.82), { ...at(36.83), id: "v2" }]);
    renderAndTick();
    const layer = registeredLayers
      .get("vehicles")!
      .find((l) => (l as { id: string }).id === "vehicles") as {
      getPickingInfo: (params: unknown) => { object?: { id: string } };
    };
    const pick = (index: number) =>
      layer.getPickingInfo({ info: { index }, mode: "hover", sourceLayer: null }).object?.id;
    expect(pick(1)).toBe("v2");
    expect(pick(-1)).toBeUndefined();
  });

  it("gives a slot taken over by another vehicle that vehicle's looks and place", () => {
    vehicleStore.replace([at(36.82)]);
    renderAndTick();
    vehicleStore.replace([{ ...at(10), id: "v9", type: "truck" }]);
    tick();
    const [drawn] = getVehiclesLayerData();
    expect(drawn.id).toBe("v9");
    expect(drawn.icon).toMatch(/^truck\|/);
    expect(drawn.position[1]).toBeCloseTo(10, 3);
  });
});

describe("VehiclesLayer publish-path efficiency (fleetsim-all-utrr)", () => {
  // The map runs a little over one update interval (500 ms) behind what it is
  // told. Tests must advance past that before treating the scene as idle.
  const SETTLE_TICKS = 50; // 50 * 16ms = 800ms

  function advanceIdleTicks(count: number) {
    for (let i = 0; i < count; i++) {
      act(() => {
        vi.advanceTimersByTime(16);
      });
    }
  }

  it("does not rebuild/republish vehicle data on a fully idle frame", () => {
    // A stationary vehicle: no position/heading change, no selection/hover,
    // no zoom/viewport/fleet change. Once settled (post-spawn snap fully
    // elapsed), further RAF ticks should not produce a new data array.
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 0, heading: 0 },
    ]);
    renderAndTick();

    // Advance past the lerp window so the vehicle is no longer "animating".
    advanceIdleTicks(SETTLE_TICKS);

    const firstData = getVehiclesLayerData();
    expect(firstData.length).toBe(1);

    const callsAfterSettling = registerCallCount.current;

    // Further idle ticks (nothing changed) should not trigger any more
    // layer registrations.
    advanceIdleTicks(20);

    // No further layer registrations means the dirty check skipped the
    // array build + publish entirely on every idle frame.
    expect(registerCallCount.current).toBe(callsAfterSettling);
    expect(getVehiclesLayerData()).toEqual(firstData);
  });

  it("resumes publishing once the store changes again after an idle stretch", () => {
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 30, heading: 0 },
    ]);
    renderAndTick();

    advanceIdleTicks(SETTLE_TICKS);

    const idleData = getVehiclesLayerData();
    const callsAfterSettling = registerCallCount.current;

    advanceIdleTicks(20);
    expect(registerCallCount.current).toBe(callsAfterSettling);

    // A genuine move should produce fresh data again.
    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.83, -1.3], speed: 30, heading: 90 },
    ]);
    // Longer: updates this far apart are taken to be a slow tick.
    advanceIdleTicks(2 * SETTLE_TICKS);

    expect(registerCallCount.current).toBeGreaterThan(callsAfterSettling);
    const movedData = getVehiclesLayerData();
    expect(movedData).not.toEqual(idleData);
    expect(movedData[0].id).toBe("v1");
  });

  it("resolves fleet colors from a precomputed map instead of per-frame CSS resolution", () => {
    const getComputedStyleSpy = vi.spyOn(window, "getComputedStyle");
    const fleetMap = makeFleetMap(["v1", { color: "#123456" }]);

    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 0, heading: 0 },
    ]);
    renderAndTick({ vehicleFleetMap: fleetMap });

    const dataAfterFirstPublish = getVehiclesLayerData();
    expect(dataAfterFirstPublish[0].icon).toBe("car|#123456");

    getComputedStyleSpy.mockClear();

    // Many idle-ish frames with the SAME fleetMap identity: resolveCSSColor
    // (which calls getComputedStyle for var(...) references) must not be
    // invoked again per vehicle per frame — plain colors like "#123456" never
    // call it anyway, so this also guards the var(...) path via the atlas
    // warm-up not re-running.
    for (let i = 0; i < 10; i++) {
      act(() => {
        vi.advanceTimersByTime(16);
      });
    }

    expect(getComputedStyleSpy).not.toHaveBeenCalled();
    getComputedStyleSpy.mockRestore();
  });

  it("rebuilds the fleet color map when the fleet map identity changes", () => {
    const fleetMapA = makeFleetMap(["v1", { color: "#111111" }]);
    const fleetMapB = makeFleetMap(["v1", { color: "#222222" }]);

    vehicleStore.replace([
      { id: "v1", name: "V1", position: [36.82, -1.29], speed: 0, heading: 0 },
    ]);
    const { rerender } = render(
      onStreet(<VehiclesLayer {...defaultProps} vehicleFleetMap={fleetMapA} />)
    );
    act(() => {
      vi.advanceTimersByTime(0);
    });
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(getVehiclesLayerData()[0].icon).toBe("car|#111111");

    rerender(onStreet(<VehiclesLayer {...defaultProps} vehicleFleetMap={fleetMapB} />));
    act(() => {
      vi.advanceTimersByTime(50);
    });

    expect(getVehiclesLayerData()[0].icon).toBe("car|#222222");
  });
});
