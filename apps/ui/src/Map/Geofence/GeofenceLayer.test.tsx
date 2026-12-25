import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import type { GeoFence } from "@moveet/shared-types";

// ---------------------------------------------------------------------------
// Capture registered layers via useRegisterLayers mock (jsdom has no WebGL —
// assert on constructed layer props, not pixels).
// ---------------------------------------------------------------------------
const { registeredLayers } = vi.hoisted(() => {
  const registeredLayers = new Map<string, unknown[]>();
  return { registeredLayers };
});

vi.mock("@/components/Map/hooks/useDeckLayers", () => ({
  useRegisterLayers: (id: string, layers: unknown[]) => {
    registeredLayers.set(id, layers);
  },
  useDeckLayersContext: () => ({
    registerLayers: () => {},
    unregisterLayers: () => {},
  }),
}));

import GeofenceLayer from "./GeofenceLayer";

function makeFence(overrides: Partial<GeoFence> = {}): GeoFence {
  return {
    id: "fence-1",
    name: "Depot Zone",
    type: "delivery",
    active: true,
    polygon: [
      [36.8, -1.28],
      [36.82, -1.28],
      [36.82, -1.3],
      [36.8, -1.3],
    ],
    ...overrides,
  } as GeoFence;
}

interface LayerLike {
  props: {
    id: string;
    pickable: boolean;
    onClick?: (info: { object?: GeoFence }) => boolean;
    updateTriggers?: Record<string, unknown>;
    getLineWidth: (d: GeoFence) => number;
    getLineColor: (d: GeoFence) => number[];
    getColor: (d: GeoFence) => number[];
    getSize?: number;
    fontSettings?: { sdf?: boolean; radius?: number; buffer?: number };
    parameters?: Record<string, unknown>;
    outlineWidth?: number;
    outlineColor?: number[];
  };
}

function getLayer(id: string): LayerLike {
  const layers = Array.from(registeredLayers.values()).flat() as LayerLike[];
  const layer = layers.find((l) => l.props.id === id);
  if (!layer) throw new Error(`layer ${id} not registered`);
  return layer;
}

beforeEach(() => {
  registeredLayers.clear();
});

describe("GeofenceLayer", () => {
  it("registers no layers when there are no fences", () => {
    render(<GeofenceLayer fences={[]} />);
    expect(registeredLayers.get("geofences")).toEqual([]);
  });

  it("fence polygons are pickable; labels are not", () => {
    render(<GeofenceLayer fences={[makeFence()]} />);
    expect(getLayer("geofences").props.pickable).toBe(true);
    expect(getLayer("geofence-labels").props.pickable).toBe(false);
  });

  it("onClick selects the clicked fence and returns true (marks the event handled)", () => {
    const onSelectFence = vi.fn();
    const fence = makeFence();
    render(<GeofenceLayer fences={[fence]} onSelectFence={onSelectFence} />);

    const handled = getLayer("geofences").props.onClick!({ object: fence });

    expect(onSelectFence).toHaveBeenCalledWith("fence-1");
    expect(handled).toBe(true);
  });

  it("onClick without a picked object does not fire the callback and lets the event bubble", () => {
    const onSelectFence = vi.fn();
    render(<GeofenceLayer fences={[makeFence()]} onSelectFence={onSelectFence} />);

    const handled = getLayer("geofences").props.onClick!({});

    expect(onSelectFence).not.toHaveBeenCalled();
    expect(handled).toBe(false);
  });

  it("still marks a fence click handled when no onSelectFence is wired", () => {
    const fence = makeFence();
    render(<GeofenceLayer fences={[fence]} />);
    expect(getLayer("geofences").props.onClick!({ object: fence })).toBe(true);
  });

  it("is not pickable and lets clicks fall through when selectable is false", () => {
    // While another interaction owns the map click, a fence must not pick
    // (returning true) and swallow DeckGL's map-level onClick.
    const onSelectFence = vi.fn();
    const fence = makeFence();
    render(<GeofenceLayer fences={[fence]} onSelectFence={onSelectFence} selectable={false} />);

    const layer = getLayer("geofences");
    expect(layer.props.pickable).toBe(false);
    expect(layer.props.onClick!({ object: fence })).toBe(false);
    expect(onSelectFence).not.toHaveBeenCalled();
  });

  it("labels enable SDF fonts so the outline props actually render", () => {
    // deck.gl warns "fontSettings.sdf is required to render outline" and drops
    // the outline entirely unless the atlas is an SDF one.
    render(<GeofenceLayer fences={[makeFence()]} />);

    const { fontSettings, outlineWidth, outlineColor } = getLayer("geofence-labels").props;

    expect(fontSettings?.sdf).toBe(true);
    expect(outlineWidth).toBeGreaterThan(0);
    // The halo colour comes from the shared map label style; jsdom has no
    // canvas to resolve the token through, so mapColor's fallback grey stands
    // in — but the alpha it was asked for survives, and that is the part this
    // layer depends on.
    expect(outlineColor).toEqual([128, 128, 128, 220]);
  });

  it("sizes the label halo so it stays inside the SDF atlas and is visible on screen", () => {
    render(<GeofenceLayer fences={[makeFence()]} />);

    const { fontSettings, outlineWidth, getSize } = getLayer("geofence-labels").props;
    const radius = fontSettings?.radius ?? 12;
    const buffer = fontSettings?.buffer ?? 4;
    const atlasFontSize = 64; // fontSettings.fontSize default

    // deck.gl divides outlineWidth by radius to get a 0..1 outline buffer, so
    // anything above the radius is clamped and the halo stops growing.
    expect(outlineWidth!).toBeLessThanOrEqual(radius);

    // Halo extent in atlas pixels; the glyph padding must be able to hold it,
    // otherwise the halo is clipped by the neighbouring glyph cell.
    const haloAtlasPx = 0.75 * outlineWidth!;
    expect(haloAtlasPx).toBeLessThanOrEqual(buffer);

    // ...and it has to survive the atlas → screen downscale.
    const haloScreenPx = haloAtlasPx * ((getSize ?? 0) / atlasFontSize);
    expect(haloScreenPx).toBeGreaterThanOrEqual(1);
  });

  it("registers its names apart from its areas, which the traffic is drawn over", () => {
    render(<GeofenceLayer fences={[makeFence()]} />);
    const ids = (group: string) =>
      ((registeredLayers.get(group) ?? []) as LayerLike[]).map((l) => l.props.id);
    expect(ids("geofences")).toEqual(["geofences"]);
    expect(ids("geofence-labels")).toEqual(["geofence-labels"]);
  });

  it("leaves names whole on a tilted map", () => {
    render(<GeofenceLayer fences={[makeFence()]} />);
    expect(getLayer("geofences").props.parameters).toEqual({ depthWriteEnabled: false });
    expect(getLayer("geofence-labels").props.parameters).toMatchObject({ depthCompare: "always" });
  });

  it("writes every name in the same ink, whatever colour the fence has", () => {
    const fence = makeFence({ color: "#000040" });
    render(<GeofenceLayer fences={[fence]} />);
    // jsdom resolves no token, so mapColor's fallback grey stands in for the ink.
    expect(getLayer("geofence-labels").props.getColor(fence)).toEqual([128, 128, 128, 255]);
    expect(getLayer("geofences").props.getLineColor(fence)).toEqual([0, 0, 64, 255]);
  });

  it("draws the selected fence with a thicker outline and pins it via updateTriggers", () => {
    const fence = makeFence();
    const other = makeFence({ id: "fence-2", name: "Other" });
    render(<GeofenceLayer fences={[fence, other]} selectedFenceId="fence-1" />);

    const layer = getLayer("geofences");
    expect(layer.props.getLineWidth(fence)).toBe(2);
    expect(layer.props.getLineWidth(other)).toBe(1);
    expect(layer.props.updateTriggers?.getLineWidth).toBe("fence-1");
  });
});
