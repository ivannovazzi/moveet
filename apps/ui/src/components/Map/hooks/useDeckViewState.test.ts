import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { MapController, MapView, WebMercatorViewport } from "@deck.gl/core";
import type { MapViewState } from "@deck.gl/core";
import type { RoadNetwork } from "@/types";
import { useDeckViewState, easeInOutCubic, followCamera } from "./useDeckViewState";
import { vehicleStore } from "@/hooks/vehicleStore";
import { getFollowing, startFollowing, stopFollowing } from "../follow";
import { resetInsets, setInset, subscribeMapTarget } from "../mapInsets";

// Default zoom when no network data is supplied (see DEFAULT_VIEW_STATE).
const DEFAULT_ZOOM = 12;

function setup() {
  return renderHook(() => useDeckViewState({ data: null, width: 800, height: 600 }));
}

/** A minimal road network spanning a small bbox so fitBounds has real extent. */
const NETWORK: RoadNetwork = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [36.6, -1.4],
          [37.0, -1.1],
        ],
      },
      properties: {},
    },
  ],
};

describe("useDeckViewState zoom controls", () => {
  it("zooms in by a full level per press and eases the transition", () => {
    const { result } = setup();
    act(() => result.current.controls.zoomIn());
    expect(result.current.viewState.zoom).toBe(DEFAULT_ZOOM + 1);
    expect(result.current.viewState.transitionDuration).toBe(200);
    expect(result.current.viewState.transitionInterpolator).toBeTruthy();
  });

  it("zooms out by a full level per press", () => {
    const { result } = setup();
    act(() => result.current.controls.zoomOut());
    expect(result.current.viewState.zoom).toBe(DEFAULT_ZOOM - 1);
  });

  it("accumulates across successive presses", () => {
    const { result } = setup();
    act(() => result.current.controls.zoomIn());
    act(() => result.current.controls.zoomIn());
    act(() => result.current.controls.zoomIn());
    expect(result.current.viewState.zoom).toBe(DEFAULT_ZOOM + 3);
  });

  it("clamps zoom-in to the view's max zoom", () => {
    const { result } = setup();
    // maxZoom is 20 → 8 presses from 12 would reach 20 and stop there.
    act(() => {
      for (let i = 0; i < 12; i++) result.current.controls.zoomIn();
    });
    expect(result.current.viewState.zoom).toBe(20);
  });

  it("floors the zoom-out at the fitted network extent so you can't zoom out into empty space", () => {
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );

    // The fit-to-bounds effect sets zoom to the fitted level and minZoom one
    // level below it.
    const fittedZoom = result.current.viewState.zoom!;
    expect(result.current.viewState.minZoom).toBeCloseTo(fittedZoom - 1, 5);
    // The world-scale floor (1) is gone — the floor now sits near the city fit.
    expect(result.current.viewState.minZoom!).toBeGreaterThan(5);

    // Hammering zoom-out cannot go below that floor.
    act(() => {
      for (let i = 0; i < 30; i++) result.current.controls.zoomOut();
    });
    expect(result.current.viewState.zoom).toBeCloseTo(fittedZoom - 1, 5);
  });
});

/** A second network, in another hemisphere — Manhattan-ish. */
const OTHER_NETWORK: RoadNetwork = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [-74.02, 40.7],
          [-73.91, 40.88],
        ],
      },
      properties: {},
    },
  ],
};

describe("centring on the loaded network", () => {
  it("carries no city until a network arrives", () => {
    const { result } = setup();
    expect(result.current.viewState.longitude).toBe(0);
    expect(result.current.viewState.latitude).toBe(0);
    expect(result.current.fitted).toBe(false);
  });

  it("centres on the network's bounds once it loads", () => {
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );

    expect(result.current.viewState.longitude).toBeCloseTo(36.8, 1);
    expect(result.current.viewState.latitude).toBeCloseTo(-1.25, 1);
    expect(result.current.fitted).toBe(true);
  });

  it("re-centres when the simulator serves a different network", () => {
    const { result, rerender } = renderHook(
      ({ data }: { data: RoadNetwork }) => useDeckViewState({ data, width: 800, height: 600 }),
      { initialProps: { data: NETWORK } }
    );
    expect(result.current.viewState.longitude!).toBeGreaterThan(0);

    rerender({ data: OTHER_NETWORK });

    expect(result.current.viewState.longitude).toBeCloseTo(-73.965, 1);
    expect(result.current.viewState.latitude).toBeCloseTo(40.79, 1);
  });

  it("keeps the user's camera across a resize of the same network", () => {
    const { result, rerender } = renderHook(
      ({ width }: { width: number }) => useDeckViewState({ data: NETWORK, width, height: 600 }),
      { initialProps: { width: 800 } }
    );
    act(() => result.current.controls.zoomIn());
    const zoomed = result.current.viewState.zoom;

    rerender({ width: 640 });

    expect(result.current.viewState.zoom).toBe(zoomed);
  });
});

/**
 * deck.gl's own controller, driven the way `ViewManager` drives it, so the size
 * correction under test is the library's and not a guess at its shape.
 */
function deckController(
  onViewStateChange: ConstructorParameters<typeof MapController>[0]["onViewStateChange"]
) {
  const view = new MapView({ id: "main" });
  let size = { width: 0, height: 0 };
  const controller = new MapController({
    timeline: undefined as never,
    eventManager: { on: () => {}, off: () => {} } as never,
    makeViewport: (viewState) => view.makeViewport({ viewState, ...size })!,
    onViewStateChange,
    onStateChange: () => {},
  });
  return (viewState: MapViewState, width: number, height: number) => {
    size = { width, height };
    controller.setProps({ ...viewState, id: "main", x: 0, y: 0, width, height } as never);
  };
}

describe("a blank map that never recovers", () => {
  it("does not let deck's size correction send the camera from before the fit back", () => {
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );
    const fittedView = { ...result.current.viewState };
    const received: unknown[] = [];
    const setProps = deckController((params) => {
      received.push(params);
      result.current.onViewStateChange(params as never);
    });

    // Deck still holds the placeholder camera when the canvas gets its size.
    const placeholder = { ...fittedView, longitude: 0, latitude: 0, zoom: DEFAULT_ZOOM };
    act(() => setProps(placeholder, 800, 600));
    act(() => setProps(placeholder, 800, 590));

    expect(received.length).toBeGreaterThan(0);
    expect(result.current.viewState).toMatchObject({
      longitude: fittedView.longitude,
      latitude: fittedView.latitude,
      zoom: fittedView.zoom,
    });
  });

  it("still follows a drag, a wheel zoom and a running fly", () => {
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );
    const moves = [
      { isDragging: true, isPanning: true },
      { isZooming: true },
      { inTransition: true },
    ];
    moves.forEach((interactionState, i) => {
      const longitude = 36.7 + i / 100;
      act(() =>
        result.current.onViewStateChange({
          viewState: { ...result.current.viewState, longitude },
          interactionState,
        })
      );
      expect(result.current.viewState.longitude).toBe(longitude);
    });
  });

  it("goes back to the network when a gesture ends far outside it", () => {
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );
    const home = result.current.viewState.longitude;
    act(() =>
      result.current.onViewStateChange({
        viewState: { ...result.current.viewState, longitude: 50 },
        interactionState: { isDragging: true },
      })
    );
    // Not mid-drag: the map must not fight the hand that is moving it.
    expect(result.current.viewState.longitude).toBe(50);

    act(() => result.current.onInteractionStateChange({ isDragging: false }));

    expect(result.current.viewState.longitude).toBeCloseTo(home, 6);
  });

  it("goes back to the network when the camera is put far outside it", () => {
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );
    const home = { ...result.current.viewState };
    act(() => result.current.controls.focusOn(0, 0, 12, { duration: 0 }));

    expect(result.current.viewState.longitude).toBeCloseTo(home.longitude, 6);
    expect(result.current.viewState.latitude).toBeCloseTo(home.latitude, 6);
  });

  it("leaves a camera just past the edge of the network alone", () => {
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );
    act(() => result.current.controls.focusOn(37.05, -1.25, 15, { duration: 0 }));

    expect(result.current.viewState.longitude).toBeCloseTo(37.05, 6);
  });
});

describe("tilting the camera", () => {
  it("opens flat, and leans back when the tilt is toggled", () => {
    const { result } = setup();
    expect(result.current.viewState.pitch).toBe(0);

    act(() => result.current.controls.toggleTilt());

    expect(result.current.viewState.pitch).toBe(45);
    expect(result.current.viewState.transitionInterpolator).toBeTruthy();
  });

  it("returns to flat on the next toggle", () => {
    const { result } = setup();
    act(() => result.current.controls.toggleTilt());
    act(() => result.current.controls.toggleTilt());

    expect(result.current.viewState.pitch).toBe(0);
  });

  it("returns to flat from a pitch a drag left behind", () => {
    const { result } = setup();
    // A rotate drag reports its own view state — the toggle reads that, not a
    // remembered flag, so one press still flattens the map.
    act(() =>
      result.current.onViewStateChange({
        viewState: { ...result.current.viewState, pitch: 17 },
      })
    );
    act(() => result.current.controls.toggleTilt());

    expect(result.current.viewState.pitch).toBe(0);
  });

  it("clamps an explicit pitch to the horizon the drag also stops at", () => {
    const { result } = setup();

    act(() => result.current.controls.setPitch(89));
    expect(result.current.viewState.pitch).toBe(60);

    act(() => result.current.controls.setPitch(-10));
    expect(result.current.viewState.pitch).toBe(0);
  });

  it("caps what a rotate drag can reach", () => {
    const { result } = setup();
    expect(result.current.viewState.maxPitch).toBe(60);
  });
});

describe("flying to a target the chrome is covering", () => {
  afterEach(() => resetInsets());

  it("centres on the target when nothing is covering the map", () => {
    const { result } = setup();
    act(() => result.current.controls.focusOn(36.82, -1.29, 15, { duration: 0 }));

    expect(result.current.viewState.longitude).toBeCloseTo(36.82, 6);
    expect(result.current.viewState.latitude).toBeCloseTo(-1.29, 6);
    expect(result.current.viewState.zoom).toBe(15);
  });

  it("offsets the camera so a panelled-over target still lands where you can see it", () => {
    const { result } = setup();
    // A 400px panel down the right edge of the 800px viewport: the target has
    // to sit at x=200, so the camera centre moves east of it.
    setInset("section-panel", { right: 400 });
    act(() => result.current.controls.focusOn(36.82, -1.29, 15, { duration: 0 }));

    const { longitude, latitude } = result.current.viewState;
    expect(longitude!).toBeGreaterThan(36.82);
    expect(latitude!).toBeCloseTo(-1.29, 6);

    // …and the target projects onto the visible half's centre line.
    const vp = new WebMercatorViewport({
      width: 800,
      height: 600,
      longitude: longitude!,
      latitude: latitude!,
      zoom: 15,
    });
    const [x, y] = vp.project([36.82, -1.29]);
    expect(x).toBeCloseTo(200, 3);
    expect(y).toBeCloseTo(300, 3);
  });

  it("says so before it goes to a target, for what stands in the way", () => {
    const { result } = setup();
    const makeWay = vi.fn();
    const unsubscribe = subscribeMapTarget(makeWay);
    act(() => result.current.controls.focusOn(36.82, -1.29, 15, { duration: 0 }));
    expect(makeWay).toHaveBeenCalledOnce();
    // Zooming is not going anywhere.
    act(() => result.current.controls.zoomIn());
    expect(makeWay).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("centres plainly when the chrome leaves too little map to aim into", () => {
    const { result } = setup();
    setInset("everything", { left: 350, right: 350 });
    act(() => result.current.controls.focusOn(36.82, -1.29, 15, { duration: 0 }));

    expect(result.current.viewState.longitude).toBeCloseTo(36.82, 6);
  });

  it("pans with the same offset, at the zoom the user is already on", () => {
    const { result } = setup();
    setInset("inspector", { right: 348 });
    act(() => result.current.controls.panTo(36.82, -1.29, { duration: 0 }));

    expect(result.current.viewState.longitude!).toBeGreaterThan(36.82);
    expect(result.current.viewState.zoom).toBe(DEFAULT_ZOOM);
  });

  it("fits a bounding box into the strip the chrome leaves, not the whole viewport", () => {
    const { result } = setup();
    act(() =>
      result.current.controls.setBounds([
        [36.7, -1.35],
        [36.9, -1.2],
      ])
    );
    const plain = { ...result.current.viewState };

    setInset("section-panel", { right: 400 });
    act(() =>
      result.current.controls.setBounds([
        [36.7, -1.35],
        [36.9, -1.2],
      ])
    );

    // Less room means a wider-out fit, and a centre pushed away from the panel.
    expect(result.current.viewState.zoom!).toBeLessThan(plain.zoom!);
    expect(result.current.viewState.longitude!).toBeGreaterThan(plain.longitude!);
  });
});

describe("fitting the network on load", () => {
  afterEach(() => resetInsets());

  it("keeps clear of the search bar, the dock and the layer rail", () => {
    setInset("search", { top: 70 });
    setInset("dock", { bottom: 80 });
    setInset("visibility-rail", { left: 60 });
    const { result } = renderHook(() =>
      useDeckViewState({ data: NETWORK, width: 800, height: 600 })
    );
    const { longitude, latitude, zoom } = result.current.viewState;
    const vp = new WebMercatorViewport({
      width: 800,
      height: 600,
      longitude: longitude!,
      latitude: latitude!,
      zoom: zoom!,
    });
    const [west, south] = vp.project([36.6, -1.4]);
    const [east, north] = vp.project([37.0, -1.1]);
    expect(west).toBeGreaterThan(60);
    expect(east).toBeLessThan(800);
    expect(north).toBeGreaterThan(70);
    expect(south).toBeLessThan(600 - 80);
  });
});

describe("camera controls held across a resize", () => {
  const CITY: [[number, number], [number, number]] = [
    [36.6, -1.4],
    [37.0, -1.1],
  ];

  it("fit and aim at the map as it is now, not as it was when they were handed out", () => {
    // The map controls sit outside the map and do not render with it, so they
    // still held the wide map's fit after the console had opened beside it.
    const { result, rerender } = renderHook(
      ({ width }: { width: number }) => useDeckViewState({ data: null, width, height: 600 }),
      { initialProps: { width: 1200 } }
    );
    const held = result.current.controls;
    rerender({ width: 500 });

    act(() => held.setBounds(CITY));
    const { longitude, latitude, zoom } = result.current.viewState;
    const vp = new WebMercatorViewport({
      width: 500,
      height: 600,
      longitude: longitude!,
      latitude: latitude!,
      zoom: zoom!,
    });
    expect(vp.project([36.6, -1.25])[0]).toBeGreaterThan(0);
    expect(vp.project([37.0, -1.25])[0]).toBeLessThan(500);
  });
});

describe("easeInOutCubic", () => {
  it("starts at 0, ends at 1 and crosses the midpoint at 0.5", () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(0.5)).toBe(0.5);
    expect(easeInOutCubic(1)).toBe(1);
  });

  it("is slower than linear at the ends and monotonic", () => {
    expect(easeInOutCubic(0.1)).toBeLessThan(0.1);
    expect(easeInOutCubic(0.9)).toBeGreaterThan(0.9);
    let prev = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      const v = easeInOutCubic(t);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe("useDeckViewState focusOn", () => {
  it("flies with an eased transition", () => {
    const { result } = setup();
    act(() => result.current.controls.focusOn(36.8, -1.3, 15, { duration: 800 }));
    expect(result.current.viewState.transitionDuration).toBe(800);
    expect(result.current.viewState.transitionEasing).toBe(easeInOutCubic);
  });
});

describe("following a vehicle", () => {
  let frames: FrameRequestCallback[] = [];
  let clock = 0;

  beforeEach(() => {
    frames = [];
    clock = 1000;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
    vi.spyOn(performance, "now").mockImplementation(() => clock);
  });
  afterEach(() => {
    act(() => stopFollowing());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetInsets();
  });

  let at: [number, number] = [-1.29, 36.82];
  const pump = (count: number, ms = 16) => {
    for (let i = 0; i < count; i++) {
      clock += ms;
      const due = frames;
      frames = [];
      act(() => {
        for (const cb of due) cb(clock);
      });
    }
  };
  const follow = () => {
    at = [-1.29, 36.82];
    vi.spyOn(vehicleStore, "getDrawnPosition").mockImplementation(() => at);
    const hook = setup();
    act(() => hook.result.current.controls.focusOn(36.9, -1.29, 17, { duration: 0 }));
    clock += 1;
    act(() => startFollowing("v1"));
    // The fly there.
    clock += 600;
    pump(60);
    return hook;
  };

  it("goes to the vehicle and then moves with it, step for step", () => {
    const { result } = follow();
    expect(result.current.viewState.longitude).toBeCloseTo(36.82, 6);

    // 40 m in a frame, as at a tempo of 60: it stands still on screen all the same.
    for (let i = 0; i < 20; i++) {
      at = [at[0], at[1] + 0.00036];
      pump(1);
      expect(result.current.viewState.longitude).toBeCloseTo(at[1], 6);
    }
    expect(result.current.viewState.zoom).toBe(17);
  });

  it("keeps it clear of what covers the map", () => {
    setInset("section-panel", { right: 400 });
    const { result } = follow();
    const { longitude, latitude } = result.current.viewState;
    const vp = new WebMercatorViewport({
      width: 800,
      height: 600,
      longitude: longitude!,
      latitude: latitude!,
      zoom: 17,
    });
    expect(vp.project([36.82, -1.29])[0]).toBeCloseTo(200, 0);
  });

  it("ends when a hand moves the map, and leaves the map where it was put", () => {
    const { result } = follow();
    act(() =>
      result.current.onViewStateChange({
        viewState: { ...result.current.viewState, longitude: 36.9 },
        interactionState: { isDragging: true, isPanning: true },
      })
    );
    act(() => result.current.onInteractionStateChange({}));
    expect(getFollowing()).toBeNull();
    pump(5);
    expect(result.current.viewState.longitude).toBe(36.9);
  });

  it("goes on through a wheel zoom, and waits for it", () => {
    const { result } = follow();
    act(() =>
      result.current.onViewStateChange({
        viewState: { ...result.current.viewState, longitude: 36.8201, zoom: 16 },
        interactionState: { isPanning: true, isZooming: true },
      })
    );
    pump(3);
    expect(result.current.viewState.longitude).toBe(36.8201);
    act(() => result.current.onInteractionStateChange({}));
    pump(80);
    expect(getFollowing()).toBe("v1");
    expect(result.current.viewState.zoom).toBe(16);
    expect(result.current.viewState.longitude).toBeCloseTo(36.82, 5);
  });

  it("ends when the camera is sent somewhere else", () => {
    const { result } = follow();
    act(() => result.current.controls.focusOn(36.9, -1.29, 15, { duration: 0 }));
    expect(getFollowing()).toBeNull();

    act(() => startFollowing("v1"));
    act(() =>
      result.current.controls.setBounds([
        [36.6, -1.4],
        [37.0, -1.1],
      ])
    );
    expect(getFollowing()).toBeNull();
  });

  it("does not touch the camera while the vehicle stands still", () => {
    const { result } = follow();
    const still = result.current.viewState;
    pump(10);
    expect(result.current.viewState).toBe(still);
  });

  it("goes after a vehicle that was set down somewhere else", () => {
    const camera: MapViewState = { longitude: 36.82, latitude: -1.29, zoom: 17 };
    const next = followCamera(camera, [36.82, -1.29], [36.95, -1.29], 16, 800, 600);
    // On its way, not thrown there.
    expect(next.longitude).toBeGreaterThan(36.82);
    expect(next.longitude).toBeLessThan(36.84);
  });
});
