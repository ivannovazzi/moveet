import { useEffect, useMemo, useState } from "react";
import { PathLayer, SolidPolygonLayer } from "@deck.gl/layers";
import { useMapContext } from "@/components/Map/hooks";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { useLandRevision, useMapRevision } from "@/data/mapRevision";
import { resolveMapColor } from "@/lib/mapColor";
import { type Land, type LandArea, type LandLine, loadLand, NO_LAND } from "./landData";

/**
 * The ground: water, parks, woods, business areas and airfields, under the
 * roads and everything else. A map made without this data keeps its plain
 * ground.
 *
 * The tones are flat and darker than any road, because the ground is there to
 * tell one part of a city from another. Green and water are still plain to see:
 * they are what people find their way by.
 */

/** From here on a stream is wide enough to be a line and not a scratch. */
export const STREAMS_MIN_ZOOM = 13;

const COLOR_TOKEN = {
  built: "var(--color-map-land-built)",
  park: "var(--color-map-land-park)",
  wood: "var(--color-map-land-wood)",
  water: "var(--color-map-land-water)",
  paved: "var(--color-map-land-paved)",
  river: "var(--color-map-land-water)",
  stream: "var(--color-map-land-water)",
  runway: "var(--color-map-land-paved)",
  taxiway: "var(--color-map-land-paved)",
} as const;

const LINE_WIDTH_M: Record<LandLine["kind"], number> = {
  stream: 3,
  river: 10,
  taxiway: 18,
  runway: 45,
};

export default function LandLayer() {
  const { viewport } = useMapContext();
  const [land, setLand] = useState<Land>(NO_LAND);
  const mapRevision = useMapRevision();
  const landRevision = useLandRevision();

  // biome-ignore lint/correctness/useExhaustiveDependencies: the revisions are the reload triggers, not inputs.
  useEffect(() => {
    let live = true;
    setLand(NO_LAND);
    loadLand().then((loaded) => {
      if (live) setLand(loaded);
    });
    return () => {
      live = false;
    };
  }, [mapRevision, landRevision]);

  const withStreams = (viewport?.zoom ?? 0) >= STREAMS_MIN_ZOOM;

  const layers = useMemo(() => {
    if (land === NO_LAND) return [];
    const color = Object.fromEntries(
      Object.entries(COLOR_TOKEN).map(([kind, token]) => [kind, resolveMapColor(token)])
    ) as Record<keyof typeof COLOR_TOKEN, ReturnType<typeof resolveMapColor>>;
    return [
      new SolidPolygonLayer<LandArea>({
        id: "land-areas",
        data: land.areas,
        getPolygon: (d) => d.rings,
        getFillColor: (d) => color[d.kind],
        extruded: false,
        ...FLAT_ON_GROUND,
      }),
      new PathLayer<LandLine>({
        id: "land-lines",
        data: withStreams ? land.lines : land.lines.filter((d) => d.kind !== "stream"),
        getPath: (d) => d.path,
        getColor: (d) => color[d.kind],
        getWidth: (d) => LINE_WIDTH_M[d.kind],
        widthMinPixels: 1,
        jointRounded: true,
        ...FLAT_ON_GROUND,
      }),
    ];
  }, [land, withStreams]);

  useRegisterLayers("land", layers);
  return null;
}
