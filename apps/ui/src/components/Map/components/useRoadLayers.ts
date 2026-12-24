import { useMemo, useState } from "react";
import type { Layer, WebMercatorViewport } from "@deck.gl/core";
import type { RoadNetwork } from "@/types";
import { resolveMapColor } from "@/lib/mapColor";
import { FLAT_ON_GROUND } from "../flatOnGround";
import { type CullRegion, nextCullRegion } from "./cullRegion";
import { computeFeatureBounds, cullRoadFeatures } from "./roadCulling";
import { MARKINGS_ZOOM, RoadLayer, type RoadPalette } from "./RoadLayer";
import { Junctions, roadMeasures, roadsByLevel, type DrawnRoad } from "./roadPaths";
import type { RoadLevel, RoadTier } from "./roadStyle";

const GROUND_TOKEN = "var(--color-map-ground)";
const TIER_TOKENS: Record<RoadTier, string> = {
  minor: "var(--color-map-road-minor)",
  street: "var(--color-map-road-street)",
  major: "var(--color-map-road-major)",
  highway: "var(--color-map-road-highway)",
};
/** How much of a road's colour is left in a tunnel. */
const TUNNEL_SHARE = 0.4;

const LAYER_IDS: Record<RoadLevel, string> = {
  tunnel: "roads-tunnels",
  ground: "roads",
  bridge: "roads-bridges",
};

type RGB = [number, number, number];

const NO_MEASURES: ArrayLike<number> = [0, 0, 0, 0];

const unit = (token: string): RGB => {
  const [r, g, b] = resolveMapColor(token);
  return [r / 255, g / 255, b / 255];
};

/** The road network as layers, cut to what is around the view. */
export function useRoadLayers(
  data: RoadNetwork,
  viewport: WebMercatorViewport | null,
  visible: boolean,
  minorFrom: number
): Layer[] {
  const bounds = useMemo(() => computeFeatureBounds(data.features), [data]);

  // Kept in state and moved on during the render: the same region object as
  // long as the view stays inside it, so nothing below runs again.
  const [held, setHeld] = useState<CullRegion | null>(null);
  const [west, south, east, north] = viewport?.getBounds() ?? [0, 0, 0, 0];
  const region = nextCullRegion(
    held,
    viewport
      ? [
          [west, south],
          [east, north],
        ]
      : null,
    viewport?.zoom ?? 0,
    minorFrom,
    MARKINGS_ZOOM[0]
  );
  if (region !== held) setHeld(region);

  const roads = useMemo(() => {
    if (!region) return null;
    const { box, minor, detail } = region;
    // The region has its margin already.
    const features = cullRoadFeatures(data.features, bounds, box);
    const levels = roadsByLevel(features, !minor);
    const measures = new Map<DrawnRoad, Float32Array>();
    if (detail) {
      const all = Object.values(levels).flat();
      const junctions = new Junctions(all);
      for (const road of all) measures.set(road, roadMeasures(road, junctions));
    }
    return { levels, measures };
  }, [data, bounds, region]);

  return useMemo(() => {
    if (!roads) return [];
    const { levels, measures } = roads;
    const palette: RoadPalette = {
      ground: unit(GROUND_TOKEN),
      casing: unit("var(--color-map-road-casing)"),
      kerb: unit("var(--color-map-road-kerb)"),
      marking: unit("var(--color-map-road-marking)"),
    };
    const colors = {} as Record<RoadTier, RGB>;
    const tunnelColors = {} as Record<RoadTier, RGB>;
    const ground = resolveMapColor(GROUND_TOKEN);
    for (const tier of Object.keys(TIER_TOKENS) as RoadTier[]) {
      const [r, g, b] = resolveMapColor(TIER_TOKENS[tier]);
      colors[tier] = [r, g, b];
      tunnelColors[tier] = [r, g, b].map(
        (value, i) => ground[i] + (value - ground[i]) * TUNNEL_SHARE
      ) as RGB;
    }
    return (["tunnel", "ground", "bridge"] as const).map(
      (level) =>
        new RoadLayer({
          ...FLAT_ON_GROUND,
          id: LAYER_IDS[level],
          data: levels[level],
          getPath: (road) => road.path,
          getColor: (road) => (level === "tunnel" ? tunnelColors : colors)[road.tier],
          getMeasures: (road) => measures.get(road) ?? NO_MEASURES,
          palette,
          bridge: level === "bridge",
          minorFrom,
          visible,
          pickable: false,
        })
    );
  }, [roads, visible, minorFrom]);
}
