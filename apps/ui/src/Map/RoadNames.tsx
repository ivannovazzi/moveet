import { useMemo, useRef } from "react";
import { TextLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import type { RoadNetwork } from "@/types";
import { useMapContext } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { resolveMapColor } from "@/lib/mapColor";
import {
  LABEL_PRIORITY,
  LABEL_TOKEN,
  mapLabelProps,
  useVisibleLabels,
  type LabelItem,
} from "@/lib/mapLabels";
import { useSettledZoom } from "./hooks/useSettledZoom";
import {
  ROAD_NAME_SIZE,
  RoadNameIndex,
  uprightAngle,
  type GeoBox,
  type RoadName,
} from "./roadNamePlacement";

/** From here in, streets are far enough apart to carry their names. */
export const ROAD_NAMES_MIN_ZOOM = 15;

/** Names sit back from what moves: a little fainter than the other labels. */
const NAME_ALPHA = 215;
/** How far beyond the view names are placed, as a share of its size. */
const AREA_MARGIN = 0.5;

const NO_LAYERS: Layer[] = [];
const NO_NAMES: RoadName[] = [];

/** `view` with a margin, kept until the view leaves it or the zoom settles anew. */
function useArea(active: boolean, zoom: number): GeoBox | null {
  const { getBoundingBox } = useMapContext();
  const last = useRef<{ zoom: number; area: GeoBox } | null>(null);
  if (!active) return null;
  const [[west, south], [east, north]] = getBoundingBox();
  const area = last.current?.area;
  const inside =
    area && west >= area.west && east <= area.east && south >= area.south && north <= area.north;
  if (!inside || last.current?.zoom !== zoom) {
    const lng = (east - west) * AREA_MARGIN;
    const lat = (north - south) * AREA_MARGIN;
    last.current = {
      zoom,
      area: { west: west - lng, south: south - lat, east: east + lng, north: north + lat },
    };
  }
  return last.current?.area ?? null;
}

/** Street names along the roads, at street zoom. */
export default function RoadNames({ network }: { network: RoadNetwork }) {
  const { viewport, viewState, getZoom } = useMapContext();
  const { settledZoom } = useSettledZoom(getZoom());
  const active = getZoom() >= ROAD_NAMES_MIN_ZOOM;
  const zoom = Math.max(settledZoom, ROAD_NAMES_MIN_ZOOM);
  const area = useArea(active, zoom);
  // In whole degrees: the names turn with the map, but not for less than shows.
  const bearing = Math.round(viewState?.bearing ?? 0);
  const pitch = Math.round(viewState?.pitch ?? 0);

  const index = useMemo(
    () => (active ? new RoadNameIndex(network.features) : null),
    [active, network]
  );
  const names = useMemo(
    () => (index && area ? index.place(area, zoom) : NO_NAMES),
    [index, area, zoom]
  );
  const items = useMemo<LabelItem[]>(
    () =>
      names.map((name) => ({
        id: name.id,
        position: name.position,
        text: name.text,
        size: ROAD_NAME_SIZE,
        priority: name.major ? LABEL_PRIORITY.majorRoadName : LABEL_PRIORITY.roadName,
        angle: uprightAngle(name.angle, bearing, pitch),
      })),
    [names, bearing, pitch]
  );
  const visible = useVisibleLabels("road-names", items, viewport, settledZoom);

  const layers = useMemo(() => {
    if (names.length === 0) return NO_LAYERS;
    return [
      new TextLayer<RoadName>({
        ...mapLabelProps(ROAD_NAME_SIZE),
        id: "road-names",
        data: names.filter(({ id }) => visible.has(id)),
        getPosition: (name) => name.position,
        getText: (name) => name.text,
        getAngle: (name) => uprightAngle(name.angle, bearing, pitch),
        getColor: resolveMapColor(LABEL_TOKEN, NAME_ALPHA),
        getTextAnchor: "middle",
        getAlignmentBaseline: "center",
        // Facing the viewer, turned to run along the road. Lying on the ground, a
        // tilted map squeezed them to a third of their height: the halo closed
        // over the letters and left a black smear. A building does not hide them.
        billboard: true,
        parameters: { depthCompare: "always", depthWriteEnabled: false },
        pickable: false,
        updateTriggers: { getAngle: [bearing, pitch] },
      }),
    ];
  }, [names, visible, bearing, pitch]);

  useRegisterLayers("road-names", layers);

  return null;
}
