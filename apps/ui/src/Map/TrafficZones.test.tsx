import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import type { Heatzone, Position } from "@/types";
import type { HeatzoneEditor } from "@/hooks/useHeatzoneEditor";
import { firePointer } from "@/test/pointer";

// ── Capture registered layers by id ────────────────────────────────
const { registeredLayers } = vi.hoisted(() => ({
  registeredLayers: new Map<string, unknown[]>(),
}));

vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: unknown[]) => {
    registeredLayers.set(id, layers);
  },
}));

// ── Mock viewport / overlay ────────────────────────────────────────
// project: [lng,lat] -> [lng*100, lat*100]; unproject inverts it.
const mapEl = document.createElement("div");
document.body.append(mapEl);
const viewport = {
  project: ([lng, lat]: [number, number]) => [lng * 100, lat * 100],
  unproject: ([x, y]: [number, number]) => [x / 100, y / 100],
};
vi.mock("@/components/Map/hooks", () => ({
  useMapContext: () => ({ viewport }),
  useOverlay: () => ({ mapHTMLElement: mapEl }),
}));

// ── Mock heatzone data + editor context ────────────────────────────
let heatzones: Heatzone[] = [];
vi.mock("@/hooks/useHeatzones", () => ({
  useHeatzones: () => heatzones,
}));

let editor: HeatzoneEditor;
vi.mock("@/data/HeatzoneEditorContext", () => ({
  useHeatzoneEditorContext: () => editor,
}));

import Heatzones, { heatzoneFillAlpha } from "./TrafficZones";

function makeEditor(overrides: Partial<HeatzoneEditor> = {}): HeatzoneEditor {
  return {
    mode: "idle",
    isDrawing: false,
    selectedId: null,
    draft: null,
    startDraw: vi.fn(),
    stopDraw: vi.fn(),
    toggleDraw: vi.fn(),
    select: vi.fn(),
    deselect: vi.fn(),
    createFromLasso: vi.fn().mockResolvedValue(undefined),
    setDraft: vi.fn(),
    clearDraft: vi.fn(),
    commitGeometry: vi.fn().mockResolvedValue(undefined),
    setIntensity: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    clearAll: vi.fn().mockResolvedValue(undefined),
    seed: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const ZONE: Heatzone = {
  type: "Feature",
  properties: {
    id: "hz-1",
    intensity: 0.5,
    timestamp: "2026-01-01T00:00:00Z",
    radius: 500,
  },
  geometry: {
    type: "Polygon",
    coordinates: [
      [0.1, 0.1],
      [0.2, 0.1],
      [0.2, 0.2],
    ] as Position[],
  },
};

const down = (x: number, y: number) => firePointer(mapEl, "pointerdown", x, y);
const move = (x: number, y: number) => firePointer(window, "pointermove", x, y);
const up = (x: number, y: number) => firePointer(window, "pointerup", x, y);

const FINGER = { pointerType: "touch", pointerId: 7 } as const;
const SECOND_FINGER = { pointerType: "touch", pointerId: 8, isPrimary: false } as const;
/** A finger put down at the first point and dragged through the others. */
function dragFinger([first, ...rest]: [number, number][]) {
  firePointer(mapEl, "pointerdown", ...first, FINGER);
  for (const point of rest) firePointer(mapEl, "pointermove", ...point, FINGER);
}
function clickAt(x: number, y: number) {
  mapEl.dispatchEvent(
    new MouseEvent("click", {
      clientX: x,
      clientY: y,
      button: 0,
      bubbles: true,
    })
  );
}

beforeEach(() => {
  registeredLayers.clear();
  heatzones = [];
  editor = makeEditor();
});

describe("Heatzones display layer", () => {
  it("registers a pickable traffic-zones PolygonLayer with one datum per zone", () => {
    heatzones = [ZONE];
    render(<Heatzones visible />);
    const layers = registeredLayers.get("traffic-zones")!;
    expect(layers.length).toBe(1);
    const layer = layers[0] as {
      props: { id: string; pickable: boolean; data: unknown[] };
    };
    expect(layer.props.id).toBe("traffic-zones");
    expect(layer.props.pickable).toBe(true);
    expect(layer.props.data.length).toBe(1);
  });

  it("registers no display layer when hidden", () => {
    heatzones = [ZONE];
    render(<Heatzones visible={false} />);
    expect(registeredLayers.get("traffic-zones")).toEqual([]);
  });

  it("ramps the committed fill alpha off a visible floor", () => {
    // Light, because zones overlap: five of them still have to let the map through.
    expect(heatzoneFillAlpha(0)).toBe(8);
    expect(1 - (1 - heatzoneFillAlpha(1) / 255) ** 5).toBeLessThan(0.4);
    // strictly increasing with intensity
    expect(heatzoneFillAlpha(0.6)).toBeGreaterThan(heatzoneFillAlpha(0.2));
  });

  it("adds a wide glow beneath the outline for the selected zone only", () => {
    heatzones = [ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-1" });
    render(<Heatzones visible />);
    const layers = registeredLayers.get("traffic-zones")! as {
      props: { id: string; data: unknown[]; filled: boolean; getLineWidth: number };
    }[];
    expect(layers.map((l) => l.props.id)).toEqual(["traffic-zones-selected-glow", "traffic-zones"]);
    const glow = layers[0];
    expect(glow.props.data).toHaveLength(1);
    expect(glow.props.filled).toBe(false);
    expect(glow.props.getLineWidth).toBe(9);
  });

  it("adds no glow when no zone is selected", () => {
    heatzones = [ZONE];
    render(<Heatzones visible />);
    const layers = registeredLayers.get("traffic-zones")! as { props: { id: string } }[];
    expect(layers.map((l) => l.props.id)).toEqual(["traffic-zones"]);
  });
});

describe("Heatzones vertex handles", () => {
  it("renders vertex handles plus a center move handle for the selected zone", () => {
    heatzones = [ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-1" });
    render(<Heatzones visible />);
    const handles = registeredLayers.get("heatzone-handles")! as {
      props: { id: string; data: unknown[]; pickable: boolean };
    }[];
    expect(handles.length).toBe(3);
    const vertexLayer = handles.find((l) => l.props.id === "heatzone-handles")!;
    const moveLayer = handles.find((l) => l.props.id === "heatzone-move-handle")!;
    // one handle per unique vertex of the selected ring
    expect(vertexLayer.props.data.length).toBe(ZONE.geometry.coordinates.length);
    // a single center move handle
    expect(moveLayer.props.data.length).toBe(1);
  });

  it("draws an unpickable target ring around the move handle", () => {
    heatzones = [ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-1" });
    render(<Heatzones visible />);
    const handles = registeredLayers.get("heatzone-handles")! as {
      props: { id: string; filled: boolean; getRadius: number; pickable: boolean };
    }[];
    const ring = handles.find((l) => l.props.id === "heatzone-move-ring")!;
    expect(ring.props.getRadius).toBe(14);
    expect(ring.props.filled).toBe(false);
    // The dot under it is the grab target — the ring must not steal the pick.
    expect(ring.props.pickable).toBe(false);
  });

  it("renders no handles when nothing is selected", () => {
    heatzones = [ZONE];
    render(<Heatzones visible />);
    expect(registeredLayers.get("heatzone-handles")).toEqual([]);
  });
});

describe("Heatzones lasso draw", () => {
  it("builds a draw-preview layer while a stroke is in progress and commits on release", () => {
    editor = makeEditor({ mode: "draw", isDrawing: true });
    render(<Heatzones visible />);

    act(() => {
      down(10, 10);
      move(20, 20);
      move(30, 10);
    });
    // preview fill + stroke + dashed closing edge present mid-stroke
    const preview = registeredLayers.get("heatzone-draw")! as { props: { id: string } }[];
    expect(preview.map((l) => l.props.id)).toEqual([
      "heatzone-draw-fill",
      "heatzone-draw",
      "heatzone-draw-closing",
    ]);

    act(() => {
      up(30, 10);
    });
    expect(editor.createFromLasso).toHaveBeenCalledTimes(1);
    const path = vi.mocked(editor.createFromLasso).mock.calls[0][0];
    // collected geo points = pixel/100
    expect(path.length).toBeGreaterThanOrEqual(3);
    expect(path[0]).toEqual([0.1, 0.1]);
  });
});

describe("Heatzones drawn with a finger", () => {
  const STROKE: [number, number][] = [
    [10, 10],
    [40, 10],
    [40, 40],
    [10, 40],
  ];
  const preview = () => registeredLayers.get("heatzone-draw");

  beforeEach(() => {
    editor = makeEditor({ mode: "draw", isDrawing: true });
    render(<Heatzones visible />);
  });

  it("draws the zone the finger goes around", () => {
    act(() => dragFinger(STROKE));
    expect(preview()).toHaveLength(3);
    act(() => void firePointer(mapEl, "pointerup", 10, 40, FINGER));
    expect(editor.createFromLasso).toHaveBeenCalledTimes(1);
    expect(preview()).toEqual([]);
  });

  it("drops the stroke when a second finger comes down, and starts none for it", () => {
    act(() => dragFinger(STROKE));
    act(() => void firePointer(mapEl, "pointerdown", 90, 90, SECOND_FINGER));
    expect(preview()).toEqual([]);
    act(() => {
      firePointer(mapEl, "pointermove", 95, 95, SECOND_FINGER);
      firePointer(mapEl, "pointermove", 12, 60, FINGER);
      firePointer(mapEl, "pointerup", 95, 95, SECOND_FINGER);
      firePointer(mapEl, "pointerup", 12, 60, FINGER);
    });
    expect(preview()).toEqual([]);
    expect(editor.createFromLasso).not.toHaveBeenCalled();
  });

  it("drops the stroke when the touch is taken away, and draws the next one", () => {
    act(() => dragFinger(STROKE));
    act(() => void firePointer(mapEl, "pointercancel", 0, 0, FINGER));
    expect(preview()).toEqual([]);
    expect(editor.createFromLasso).not.toHaveBeenCalled();
    act(() => dragFinger(STROKE));
    act(() => void firePointer(mapEl, "pointerup", 10, 40, FINGER));
    expect(editor.createFromLasso).toHaveBeenCalledTimes(1);
  });
});

describe("Heatzones lasso preview shape", () => {
  it("draws only the stroke until the lasso has three points", () => {
    editor = makeEditor({ mode: "draw", isDrawing: true });
    render(<Heatzones visible />);
    act(() => {
      down(10, 10);
      move(20, 20);
    });
    // Two points enclose no area: neither the fill nor the closing edge earns
    // its place yet (the closing edge would retrace the only segment drawn).
    const preview = registeredLayers.get("heatzone-draw")! as { props: { id: string } }[];
    expect(preview.map((l) => l.props.id)).toEqual(["heatzone-draw"]);
  });

  it("closes the dashed edge from the last point back to the first", () => {
    editor = makeEditor({ mode: "draw", isDrawing: true });
    render(<Heatzones visible />);
    act(() => {
      down(10, 10);
      move(20, 20);
      move(30, 10);
    });
    const preview = registeredLayers.get("heatzone-draw")! as {
      props: { id: string; data: { path: [number, number][] }[]; getWidth: number };
    }[];
    const closing = preview.find((l) => l.props.id === "heatzone-draw-closing")!;
    const [path] = closing.props.data;
    expect(path.path[0]).toEqual([0.3, 0.1]);
    expect(path.path[1]).toEqual([0.1, 0.1]);
    expect(closing.props.getWidth).toBe(1.5);
  });
});

describe("Heatzones suppressNextClick", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function armViaDraw() {
    editor = makeEditor({ mode: "draw", isDrawing: true });
    render(<Heatzones visible />);
    // A draw gesture arms the click suppressor on mouseup.
    act(() => {
      down(10, 10);
      up(10, 10);
    });
  }

  function clickPrevented(): boolean {
    const ev = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    act(() => {
      window.dispatchEvent(ev);
    });
    return ev.defaultPrevented;
  }

  it("swallows a click on the same tick exactly once", () => {
    armViaDraw();
    expect(clickPrevented()).toBe(true); // the drag's synthetic click is eaten
    expect(clickPrevented()).toBe(false); // a subsequent click passes through
  });

  it("does not swallow a click on a later tick (suppressor auto-expires)", () => {
    armViaDraw();
    act(() => {
      vi.runAllTimers(); // no click arrived; the suppressor expires next tick
    });
    expect(clickPrevented()).toBe(false);
  });

  it("does not leak listeners when armed repeatedly", () => {
    armViaDraw();
    // Arm a second time before any click consumes the first suppressor.
    act(() => {
      down(12, 12);
      up(12, 12);
    });
    expect(clickPrevented()).toBe(true); // only one suppressor is active
    expect(clickPrevented()).toBe(false);
    act(() => {
      vi.runAllTimers();
    });
    expect(clickPrevented()).toBe(false); // nothing lingering
  });
});

describe("Heatzones reshape", () => {
  it("drafts on drag-move and commits geometry once on release (not per move)", () => {
    heatzones = [ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-1" });
    render(<Heatzones visible />);

    // first handle projects to pixel (10,10)
    act(() => {
      down(10, 10);
      move(15, 15);
      move(18, 18);
    });
    expect(editor.setDraft).toHaveBeenCalled();
    expect(editor.commitGeometry).not.toHaveBeenCalled();

    act(() => {
      up(18, 18);
    });
    expect(editor.commitGeometry).toHaveBeenCalledTimes(1);
    const [id, coords] = vi.mocked(editor.commitGeometry).mock.calls[0];
    expect(id).toBe("hz-1");
    // dragged vertex 0 moved to unproject(18,18) = [0.18,0.18]
    expect(coords[0]).toEqual([0.18, 0.18]);
  });
});

describe("Heatzones reshaped with a finger", () => {
  beforeEach(() => {
    heatzones = [ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-1" });
    render(<Heatzones visible />);
  });

  it("takes a handle from beside it, and moves it", () => {
    act(() =>
      dragFinger([
        [0, 0],
        [30, 30],
      ])
    );
    act(() => void firePointer(mapEl, "pointerup", 30, 30, FINGER));
    expect(vi.mocked(editor.commitGeometry).mock.calls[0][1][0]).toEqual([0.3, 0.3]);
  });

  it("puts the zone back when a second finger comes down", () => {
    act(() =>
      dragFinger([
        [10, 10],
        [30, 30],
      ])
    );
    act(() => void firePointer(mapEl, "pointerdown", 90, 90, SECOND_FINGER));
    act(() => void firePointer(mapEl, "pointerup", 30, 30, FINGER));
    expect(editor.clearDraft).toHaveBeenCalled();
    expect(editor.commitGeometry).not.toHaveBeenCalled();
  });
});

// A larger zone so interior points are clear of every vertex-handle radius.
const BIG_ZONE: Heatzone = {
  type: "Feature",
  properties: {
    id: "hz-big",
    intensity: 0.5,
    timestamp: "2026-01-01T00:00:00Z",
    radius: 500,
  },
  geometry: {
    type: "Polygon",
    // projects to (0,0)(100,0)(100,100)(0,100); centroid -> pixel (50,50)
    coordinates: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ] as Position[],
  },
};

describe("Heatzones move / body passthrough", () => {
  it("moves the whole zone when dragging the center handle", () => {
    heatzones = [BIG_ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-big" });
    render(<Heatzones visible />);

    // Center handle sits at pixel (50,50); grab and drag it by +10px.
    act(() => {
      down(50, 50);
      move(60, 60);
    });
    expect(editor.setDraft).toHaveBeenCalled();

    act(() => {
      up(60, 60);
    });
    expect(editor.commitGeometry).toHaveBeenCalledTimes(1);
    const [id, coords] = vi.mocked(editor.commitGeometry).mock.calls[0];
    expect(id).toBe("hz-big");
    // every vertex translated by unproject(+10px) = +0.1 deg
    expect(coords[0][0]).toBeCloseTo(0.1);
    expect(coords[0][1]).toBeCloseTo(0.1);
  });

  it("does NOT capture a press on the zone body (away from handles) - deck pans/picks it", () => {
    heatzones = [BIG_ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-big" });
    render(<Heatzones visible />);

    // (50,20): inside the polygon but far from every vertex and the center handle.
    act(() => {
      down(50, 20);
      move(60, 30);
      up(60, 30);
    });
    expect(editor.setDraft).not.toHaveBeenCalled();
    expect(editor.commitGeometry).not.toHaveBeenCalled();
  });
});

describe("Heatzones selection (plain click, non-hijacking)", () => {
  it("selects the zone under a plain click", () => {
    heatzones = [BIG_ZONE];
    render(<Heatzones visible />); // idle
    act(() => clickAt(50, 50)); // inside BIG_ZONE (projects to geo [0.5,0.5])
    expect(editor.select).toHaveBeenCalledWith("hz-big");
  });

  it("deselects when clicking empty map", () => {
    heatzones = [BIG_ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-big" });
    render(<Heatzones visible />);
    act(() => clickAt(500, 500)); // geo [5,5] - outside the zone
    expect(editor.deselect).toHaveBeenCalledTimes(1);
  });

  it("leaves the zone alone while a click places something", () => {
    heatzones = [ZONE];
    const { rerender } = render(<Heatzones visible selectable={false} />);
    down(18, 12);
    // Placing is over before the browser reports the click of the same press.
    rerender(<Heatzones visible selectable />);
    clickAt(18, 12);
    expect(editor.select).not.toHaveBeenCalled();
    down(18, 12);
    clickAt(18, 12);
    expect(editor.select).toHaveBeenCalledWith("hz-1");
  });

  it("does not grab a handle of the selected zone while a click places something", () => {
    heatzones = [ZONE];
    editor = makeEditor({ mode: "selected", selectedId: "hz-1" });
    render(<Heatzones visible selectable={false} />);
    down(10, 10);
    move(40, 40);
    up(40, 40);
    clickAt(40, 40);
    expect(editor.commitGeometry).not.toHaveBeenCalled();
    expect(editor.deselect).not.toHaveBeenCalled();
  });

  it("does not (de)select while drawing", () => {
    heatzones = [BIG_ZONE];
    editor = makeEditor({ mode: "draw", isDrawing: true });
    render(<Heatzones visible />);
    act(() => clickAt(50, 50));
    expect(editor.select).not.toHaveBeenCalled();
    expect(editor.deselect).not.toHaveBeenCalled();
  });
});
