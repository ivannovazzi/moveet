import { useMemo } from "react";
import { LineLayer, ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type { Layer, PickingInfo } from "@deck.gl/core";
import type { Position } from "@/types";
import type { StartPointDraft } from "@/hooks/useStartPoints";
import { resolveMapColor } from "@/lib/mapColor";
import { LABEL_TOKEN, mapLabelProps } from "@/lib/mapLabels";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { isPlainClick } from "@/components/Map/pointerPress";

export const START_POINTS_LAYER_ID = "start-points";

/**
 * Start points share the draw tools' blue: they are configuration being
 * authored on the map, not live state, and the selected one takes the
 * selection blue the rest of the map uses for "this one".
 */
const POINT_TOKEN = "var(--color-overlay-draw)";
const SELECTED_TOKEN = "var(--color-route-selected)";
const DESTINATION_TOKEN = "var(--color-overlay-ok)";

/** Heading arrow length: the spread's radius, within readable bounds. */
const MIN_ARROW_M = 60;
const MAX_ARROW_M = 600;

type RGBA = [number, number, number, number];

interface PointDatum {
  key: string;
  /** `[lng, lat]`, deck.gl order. */
  position: [number, number];
  spread: number;
  selected: boolean;
  label: string;
}

interface SegmentDatum {
  key: string;
  from: [number, number];
  to: [number, number];
  selected: boolean;
}

const NO_LAYERS: Layer[] = [];

function toDeck([lat, lng]: Position): [number, number] {
  return [lng, lat];
}

/**
 * The point `meters` from `[lng, lat]` along a compass `bearing` (0 = north,
 * clockwise). Flat-earth offset: plenty at the length of an arrow.
 */
export function offsetAlongBearing(
  [lng, lat]: [number, number],
  bearing: number,
  meters: number
): [number, number] {
  const rad = (bearing * Math.PI) / 180;
  const dLat = (meters * Math.cos(rad)) / 111_320;
  const dLng = (meters * Math.sin(rad)) / (111_320 * Math.cos((lat * Math.PI) / 180));
  return [lng + dLng, lat + dLat];
}

export interface StartPointsLayerProps {
  points: StartPointDraft[];
  selectedKey: string | null;
  /** Clicking a point selects it for editing; omitted = not pickable. */
  onSelect?: (key: string) => void;
}

/**
 * Configured start points: the spread disc (in metres, so it zooms with the
 * map), the point itself, an arrow for the initial heading, and a line to the
 * first destination. Numbered to match the panel's list.
 *
 * Static geography that changes only on edit, so every layer is memoised on
 * the draft; nothing here runs per frame.
 */
export default function StartPointsLayer({ points, selectedKey, onSelect }: StartPointsLayerProps) {
  const layers = useMemo(() => {
    if (points.length === 0) return NO_LAYERS;

    const base = resolveMapColor(POINT_TOKEN);
    const sel = resolveMapColor(SELECTED_TOKEN);
    const dest = resolveMapColor(DESTINATION_TOKEN);
    const label = resolveMapColor(LABEL_TOKEN);
    const tone = (selected: boolean, alpha: number): RGBA => {
      const [r, g, b] = selected ? sel : base;
      return [r, g, b, alpha];
    };

    const data: PointDatum[] = [];
    const headings: SegmentDatum[] = [];
    const routes: SegmentDatum[] = [];
    const destinations: SegmentDatum[] = [];

    points.forEach((point, index) => {
      const position = toDeck(point.position);
      const selected = point.key === selectedKey;
      const spread = point.spreadMeters ?? 0;
      data.push({ key: point.key, position, spread, selected, label: String(index + 1) });
      if (point.heading !== undefined) {
        const length = Math.min(Math.max(spread, MIN_ARROW_M), MAX_ARROW_M);
        headings.push({
          key: point.key,
          from: position,
          to: offsetAlongBearing(position, point.heading, length),
          selected,
        });
      }
      if (point.destination) {
        const to = toDeck(point.destination);
        routes.push({ key: point.key, from: position, to, selected });
        destinations.push({ key: point.key, from: to, to, selected });
      }
    });

    const selectionKey = selectedKey ?? "";
    const pickable = onSelect !== undefined;
    const onClick = pickable
      ? (info: PickingInfo<PointDatum>, event?: { srcEvent?: object }) => {
          if (!info.object || !isPlainClick(event)) return false;
          onSelect(info.object.key);
          return true;
        }
      : undefined;

    const result: Layer[] = [
      new ScatterplotLayer<PointDatum>({
        id: `${START_POINTS_LAYER_ID}-spread`,
        data: data.filter((d) => d.spread > 0),
        getPosition: (d) => d.position,
        getRadius: (d) => d.spread,
        radiusUnits: "meters",
        getFillColor: (d) => tone(d.selected, d.selected ? 46 : 26),
        getLineColor: (d) => tone(d.selected, d.selected ? 200 : 120),
        getLineWidth: 1,
        lineWidthUnits: "pixels",
        stroked: true,
        pickable: false,
        updateTriggers: { getFillColor: selectionKey, getLineColor: selectionKey },
      }),
    ];

    if (routes.length > 0) {
      result.push(
        new LineLayer<SegmentDatum>({
          id: `${START_POINTS_LAYER_ID}-routes`,
          data: routes,
          getSourcePosition: (d) => d.from,
          getTargetPosition: (d) => d.to,
          getColor: (d) => {
            const [r, g, b] = dest;
            return [r, g, b, d.selected ? 200 : 110];
          },
          getWidth: 1.5,
          widthUnits: "pixels",
          pickable: false,
          updateTriggers: { getColor: selectionKey },
        }),
        new ScatterplotLayer<SegmentDatum>({
          id: `${START_POINTS_LAYER_ID}-destinations`,
          data: destinations,
          getPosition: (d) => d.to,
          getRadius: 6,
          radiusUnits: "pixels",
          getFillColor: [0, 0, 0, 0],
          getLineColor: (d) => {
            const [r, g, b] = dest;
            return [r, g, b, d.selected ? 255 : 190];
          },
          getLineWidth: 2,
          lineWidthUnits: "pixels",
          stroked: true,
          filled: false,
          pickable: false,
          updateTriggers: { getLineColor: selectionKey },
        })
      );
    }

    if (headings.length > 0) {
      result.push(
        new LineLayer<SegmentDatum>({
          id: `${START_POINTS_LAYER_ID}-headings`,
          data: headings,
          getSourcePosition: (d) => d.from,
          getTargetPosition: (d) => d.to,
          getColor: (d) => tone(d.selected, 230),
          getWidth: 2.5,
          widthUnits: "pixels",
          pickable: false,
          updateTriggers: { getColor: selectionKey },
        })
      );
    }

    result.push(
      new ScatterplotLayer<PointDatum>({
        id: `${START_POINTS_LAYER_ID}-points`,
        data,
        getPosition: (d) => d.position,
        getRadius: (d) => (d.selected ? 9 : 8),
        radiusUnits: "pixels",
        getFillColor: (d) => tone(d.selected, 255),
        getLineColor: [label[0], label[1], label[2], 255],
        getLineWidth: 1.5,
        lineWidthUnits: "pixels",
        stroked: true,
        pickable,
        onClick,
        updateTriggers: { getFillColor: selectionKey, getRadius: selectionKey },
      }),
      new TextLayer<PointDatum>({
        ...mapLabelProps(10),
        id: `${START_POINTS_LAYER_ID}-labels`,
        data,
        getPosition: (d) => d.position,
        getText: (d) => d.label,
        getColor: [label[0], label[1], label[2], 255],
        getTextAnchor: "middle",
        getAlignmentBaseline: "center",
        pickable: false,
      })
    );

    return result;
  }, [points, selectedKey, onSelect]);

  useRegisterLayers(START_POINTS_LAYER_ID, layers);
  return null;
}
