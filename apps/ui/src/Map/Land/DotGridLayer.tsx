import { useMemo } from "react";
import { ScatterplotLayer } from "@deck.gl/layers";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useMapContext } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { resolveMapColor } from "@/lib/mapColor";
import { dotGridFrame, dotGridPoints } from "./dotGrid";

const DOT_TOKEN = "var(--color-map-dot)";
const DOT_RADIUS_PX = 0.85;

/** Tilted, the far dots crowd together, so the whole grid steps back. */
const FULL_TILT = 60;
const TILTED_STRENGTH = 0.45;

/**
 * Faint dots on the ground of the map, under water, parks, roads and everything
 * else (see `dotGrid`). They move with the map: dots fixed to the screen would
 * look like dirt on the glass as soon as the streets slid along under them.
 *
 * Cheap: some thousand points in two draw calls, made again only when the camera
 * leaves the blocks it has or a zoom level passes.
 */
export default function DotGridLayer() {
  const { viewport } = useMapContext();
  const frame = viewport ? dotGridFrame(viewport) : null;
  const { level = 0, x0 = 0, x1 = 0, y0 = 0, y1 = 0 } = frame ?? {};

  const points = useMemo(() => dotGridPoints({ level, x0, x1, y0, y1 }), [level, x0, x1, y0, y1]);

  const tilt = Math.min(1, (viewport?.pitch ?? 0) / FULL_TILT);
  const strength = 1 - tilt * (1 - TILTED_STRENGTH);
  // In a few steps, so that a zoom does not make two new layers every frame.
  const fine = Math.round((frame?.fine ?? 0) * 20) / 20;

  const layers = useMemo(() => {
    const dots = (id: string, data: [number, number][], opacity: number) =>
      new ScatterplotLayer<[number, number]>({
        id,
        data,
        getPosition: (d) => d,
        getFillColor: resolveMapColor(DOT_TOKEN),
        getRadius: DOT_RADIUS_PX,
        radiusUnits: "pixels",
        opacity,
        ...FLAT_ON_GROUND,
      });
    return [
      dots("map-dots", points.coarse, strength),
      dots("map-dots-between", points.between, strength * fine),
    ];
  }, [points, strength, fine]);

  useRegisterLayers("map-dots", layers);
  return null;
}
