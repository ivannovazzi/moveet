import { useMemo, useEffect } from "react";
import { PathLayer, TextLayer } from "@deck.gl/layers";
import type { Position, Road } from "@/types";
import { useMapContext, useMapControls } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useSettledZoom } from "./hooks/useSettledZoom";
import { placeOnRoad, uprightAngle, type RoadNameSpot } from "./roadNamePlacement";
import { METERS_PER_PIXEL_AT_Z0 } from "./Vehicle/vehicleAppearance";
import { resolveMapColor } from "@/lib/mapColor";
import {
  LABEL_PRIORITY,
  LABEL_TOKEN,
  estimateLabelSize,
  mapLabelProps,
  useVisibleLabels,
  type LabelItem,
} from "@/lib/mapLabels";

/** Label size, shared between the TextLayer and the declutter pass. */
const LABEL_SIZE = 14;

/** Between the road's line and the name written on it, in pixels. */
const LABEL_GAP = 3;
/** Room along the road beyond the name itself, in pixels. */
const LABEL_MARGIN = 12;

interface DirectionProps {
  road: Road;
  /** Writes the road's name along it. */
  named?: boolean;
}

function getBounds(streets: Position[]): [Position, Position] {
  const bounds = {
    min: { x: Infinity, y: Infinity },
    max: { x: -Infinity, y: -Infinity },
  };
  streets.forEach(([x, y]) => {
    bounds.min.x = Math.min(bounds.min.x, x);
    bounds.min.y = Math.min(bounds.min.y, y);
    bounds.max.x = Math.max(bounds.max.x, x);
    bounds.max.y = Math.max(bounds.max.y, y);
  });
  return [
    [bounds.min.x, bounds.min.y],
    [bounds.max.x, bounds.max.y],
  ];
}

export default function DirectionMap({ road, named = true }: DirectionProps) {
  const { setBounds } = useMapControls();
  const { viewport, viewState, getZoom } = useMapContext();
  const { settledZoom } = useSettledZoom(getZoom());
  // In steps: the name only ever flips over, so it need not follow every degree.
  const bearing = Math.round((viewState?.bearing ?? 0) / 15) * 15;

  useEffect(() => {
    setBounds(getBounds(road.streets.flat()));
  }, [road.streets, setBounds]);

  const spot = useMemo(() => {
    const first = road.streets[0]?.[0];
    if (!named || !first) return null;
    const metersPerPixel =
      (METERS_PER_PIXEL_AT_Z0 * Math.cos((first[1] * Math.PI) / 180)) / 2 ** settledZoom;
    const need = estimateLabelSize(road.name, LABEL_SIZE).w + 2 * LABEL_MARGIN;
    return placeOnRoad(road.streets, need * metersPerPixel);
  }, [road, named, settledZoom]);

  // The road the operator explicitly selected outranks every other label on the
  // map, so this registers at the top of the priority scale and the POI carpet
  // yields to it rather than the other way round.
  const labelItems = useMemo<LabelItem[]>(
    () =>
      spot === null
        ? []
        : [
            {
              id: "selected-road",
              position: spot.position,
              angle: spot.angle === null ? undefined : spot.angle + bearing,
              text: road.name,
              size: LABEL_SIZE,
              priority: LABEL_PRIORITY.selectedRoad,
            },
          ],
    [spot, bearing, road.name]
  );

  const visibleLabels = useVisibleLabels("selected-road-label", labelItems, viewport, settledZoom);

  const layers = useMemo(() => {
    if (road.streets.length === 0) return [];

    const pathData = road.streets.map((street, i) => ({
      id: `road-street-${i}`,
      path: street as [number, number][],
    }));

    const label = visibleLabels.has("selected-road") ? spot : null;
    const along = label?.angle ?? null;
    const angle = along === null ? 0 : uprightAngle(along, bearing);
    const up = ((angle + 90) * Math.PI) / 180;

    return [
      new PathLayer<(typeof pathData)[number]>({
        id: "selected-road-paths",
        data: pathData,
        getPath: (d) => d.path,
        getColor: resolveMapColor(LABEL_TOKEN),
        getWidth: 2,
        widthUnits: "pixels",
        jointRounded: true,
        capRounded: true,
        // Not pickable: the path has no click handler, so a hover highlight
        // would imply interactivity it doesn't have (a click falls through
        // to the map and clears the selection).
        pickable: false,
      }),
      new TextLayer({
        ...mapLabelProps(LABEL_SIZE),
        ...FLAT_ON_GROUND,
        id: "selected-road-label",
        data: label ? [label] : [],
        getPosition: (d: RoadNameSpot) => d.position,
        getText: () => `${road.name}`,
        getColor: resolveMapColor(LABEL_TOKEN),
        getTextAnchor: "middle",
        // Written on the line, not across it: both are the same light colour.
        getAlignmentBaseline: "bottom",
        // Along the road, on the ground, where it has room; upright elsewhere.
        getAngle: angle,
        getPixelOffset: [LABEL_GAP * Math.cos(up), -LABEL_GAP * Math.sin(up)],
        billboard: along === null,
        pickable: false,
      }),
    ];
  }, [road, spot, bearing, visibleLabels]);

  useRegisterLayers("selected-road", layers);

  return null;
}
