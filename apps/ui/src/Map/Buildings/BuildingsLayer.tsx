import { useEffect, useMemo, useState } from "react";
import { useMapContext } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { useMapRevision } from "@/data/mapRevision";
import { useMapLight } from "@/components/Map/light";
import { resolveMapColor } from "@/lib/mapColor";
import { BuildingsMeshLayer } from "./BuildingsMeshLayer";
import {
  type Building,
  type BuildingsIndex,
  loadBuildingsIndex,
  loadTile,
  tilesInView,
} from "./buildingsData";

/**
 * Optional 3D buildings: OSM footprints extruded to their tagged (or default)
 * height, from the simulator's pre-cut z14 tiles.
 *
 * Mounted (and lazy-loaded) from `Map.tsx` only while the Buildings toggle is
 * on, so the off state costs nothing. Below {@link BUILDINGS_MIN_ZOOM} nothing
 * is fetched or drawn: a city's worth of footprints at that scale is noise and
 * hundreds of thousands of polygons. At street zoom only the tiles in view are
 * fetched, each its own layer so a tile is tessellated once and kept while it
 * stays on screen.
 *
 * Neutral, so that it reads as context for the vehicles, routes and overlays.
 * Solid: a see-through city shows the inside of every wall, in whatever order
 * they were drawn. What drives behind a building still shows as an outline
 * (see `VehicleMeshLayer`). Not pickable.
 */

export const BUILDINGS_MIN_ZOOM = 14;
/** Upper bound on tiles drawn at once, nearest the view centre first. */
export const MAX_VISIBLE_TILES = 24;

const BUILDING_TOKEN = "var(--color-map-building)";

/** What the map's data gives a building whose height nobody has recorded, metres. */
const DEFAULT_HEIGHT_M = 7;

/**
 * The height to draw. Most buildings have none on record and carry the same
 * default, which makes a city look like a sheet with holes. They vary around it
 * here, always the same for the same building; a recorded height is kept.
 */
export function drawnHeight({ height, polygon }: Building): number {
  if (height !== DEFAULT_HEIGHT_M) return height;
  const seed = Math.sin(polygon[0] * 91_283.7 + polygon[1] * 47_111.3) * 43_758.5;
  return DEFAULT_HEIGHT_M * (0.7 + 0.7 * (seed - Math.floor(seed)));
}

const EMPTY: string[] = [];

export default function BuildingsLayer() {
  const { viewport } = useMapContext();
  const [index, setIndex] = useState<BuildingsIndex | null>(null);
  const [tiles, setTiles] = useState<ReadonlyMap<string, Building[]>>(() => new Map());
  const mapRevision = useMapRevision();

  // Reloads the index (and drops the drawn tiles) when the simulator switches maps.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mapRevision` is the reload trigger, not an input.
  useEffect(() => {
    let live = true;
    setTiles(new Map());
    loadBuildingsIndex().then((loaded) => {
      if (live) setIndex(loaded);
    });
    return () => {
      live = false;
    };
  }, [mapRevision]);

  const available = useMemo(() => new Set(index?.tiles ?? []), [index]);

  // The visible tile set as one string, so the per-frame viewport only causes
  // work when the set of tiles actually changes.
  const zoom = viewport?.zoom ?? 0;
  const keyString =
    index && viewport && zoom >= BUILDINGS_MIN_ZOOM
      ? tilesInView(
          viewport.getBounds() as [number, number, number, number],
          index,
          MAX_VISIBLE_TILES,
          available
        ).join(",")
      : "";
  const keys = useMemo(() => (keyString ? keyString.split(",") : EMPTY), [keyString]);

  useEffect(() => {
    if (!index) return;
    let live = true;
    const wanted = new Set(keys);
    // Drop tiles that left the view; the module cache keeps recent ones, so
    // panning back is a cache hit rather than a refetch.
    setTiles((prev) => {
      if ([...prev.keys()].every((k) => wanted.has(k))) return prev;
      return new Map([...prev].filter(([k]) => wanted.has(k)));
    });
    for (const key of keys) {
      loadTile(key, index).then((buildings) => {
        if (!live) return;
        setTiles((prev) => {
          if (prev.get(key) === buildings) return prev;
          return new Map(prev).set(key, buildings);
        });
      });
    }
    return () => {
      live = false;
    };
  }, [index, keys]);

  const fillColor = useMemo(() => resolveMapColor(BUILDING_TOKEN), []);
  const light = useMapLight();

  const layers = useMemo(
    () =>
      keys.flatMap((key) => {
        const data = tiles.get(key);
        if (!data || data.length === 0) return [];
        return [
          new BuildingsMeshLayer({
            id: `buildings-${key}`,
            data,
            extruded: true,
            filled: true,
            wireframe: false,
            positionFormat: "XY",
            getPolygon: (d) => d.polygon,
            getElevation: drawnHeight,
            getFillColor: fillColor,
            light,
            pickable: false,
          }),
        ];
      }),
    [keys, tiles, fillColor, light]
  );

  useRegisterLayers("buildings", layers);

  return null;
}
