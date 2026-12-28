import { useMemo } from "react";
import { PathStyleExtension, type PathStyleExtensionProps } from "@deck.gl/extensions";
import { PathLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import { useTraffic } from "@/hooks/useTraffic";
import { useMapContext } from "@/components/Map/hooks";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { resolveMapColor } from "@/lib/mapColor";
import { CASING_TOKEN } from "@/lib/mapLabels";
import type { RoadNetwork } from "@/types";
import { renderInSlot, useLegendSlot, type LegendSlot } from "./LegendStack";
import { LaneOffsetExtension, type LaneOffsetProps } from "./laneOffsetExtension";
import TrafficLegend from "./TrafficLegend";
import {
  colorScale,
  laneSpread,
  SMALL_ROADS_FROM_ZOOM,
  TRAFFIC_CLOSED,
  TRAFFIC_LEVELS,
  TRAFFIC_ZOOMS,
  trafficLine,
  type TrafficLine,
} from "./trafficRoads";

const FREE = 1;

/**
 * Far out, where metres come to nothing, the colours hold at these widths: for
 * both directions in one line, and for each on its own.
 */
const FREE_MIN_PX = [2, 1.75] as const;
const SLOW_MIN_PX = [3, 2.5] as const;
const between = ([shared, apart]: readonly [number, number], spread: number) =>
  shared + (apart - shared) * spread;

/** The dark edge of the slower levels, which dark red on a grey road needs. */
const EDGE_SCALE = 1.35;

const laneOffset = new LaneOffsetExtension();

/** The bands of a closed road, in line widths; they run on over the points of the road. */
const BANDS: [number, number] = [1.5, 1.5];
const bands = new PathStyleExtension({ dash: true, highPrecisionDash: true });

const NO_LAYERS: Layer[] = [];
const NO_LINES: TrafficLine[] = [];

const shared = {
  ...FLAT_ON_GROUND,
  getPath: (line: TrafficLine) => line.path,
  widthUnits: "meters" as const,
  jointRounded: true,
  capRounded: true,
  pickable: false,
  extensions: [laneOffset],
};

/** Opacity of the green while the heatmap is what to look at. deck.gl takes it to the power of 1/2.2. */
const QUIET_FREE = 0.05;
/** The same for the slower levels: still there to read, but the heat shows through. */
const QUIET_SLOW = 0.4;

interface TrafficOverlayProps {
  network: RoadNetwork;
  /** The colours step back, most of all on the roads that run freely. */
  quiet?: boolean;
  /** Where the legend is portalled; inline when absent (tests, no stack yet). */
  legendSlot?: LegendSlot;
}

/** How the traffic runs, painted on the roads: each direction on its own half. */
export default function TrafficOverlay({ network, quiet, legendSlot }: TrafficOverlayProps) {
  const slot = useLegendSlot();
  const latest = useTraffic();
  const { getZoom } = useMapContext();
  const zoom = getZoom();
  // In steps, so that the layers are left alone while the map zooms.
  const detail = Math.max(0, ...TRAFFIC_ZOOMS.filter((from) => from <= zoom));
  const spread = laneSpread(zoom);
  const widthScale = colorScale(zoom);

  // After a map switch the traffic and the network arrive one after the other.
  const traffic = latest?.ways === network.features.length ? latest : null;
  const { known, driveSide, roads } = traffic ?? {};

  // Green lies under every main road and never changes, so a big city's roads are
  // uploaded once. What is slow is painted over it.
  const free = useMemo(() => {
    if (!known || !driveSide) return NO_LINES;
    return known
      .map(([way, from, to]) => trafficLine([way, from, to, FREE], network.features, driveSide))
      .filter((line) => line !== null)
      .filter((line) => line.fromZoom < SMALL_ROADS_FROM_ZOOM);
  }, [known, driveSide, network]);

  const slow = useMemo(() => {
    if (!roads || !driveSide) return NO_LINES;
    return (
      Array.from(roads.values())
        .filter(([, , , level]) => level > FREE)
        // The worst on top, where roads meet.
        .sort((a, b) => a[3] - b[3])
        .map((road) => trafficLine(road, network.features, driveSide))
        .filter((line) => line !== null)
    );
  }, [roads, driveSide, network]);

  const freeLayers = useMemo(() => {
    const color = resolveMapColor(TRAFFIC_LEVELS[0].token);
    return TRAFFIC_ZOOMS.filter((from) => from < SMALL_ROADS_FROM_ZOOM).map((from) => ({
      from,
      props: {
        ...shared,
        id: `traffic-overlay-free-${from}`,
        data: free.filter((line) => line.fromZoom === from),
        getColor: color,
        getWidth: (line: TrafficLine) => line.widthMeters,
        getLaneOffset: (line: TrafficLine) => line.offset,
      },
    }));
  }, [free]);

  const layers = useMemo(() => {
    if (free.length === 0 && slow.length === 0) return NO_LAYERS;
    const shown = slow.filter((line) => line.fromZoom <= detail);
    const closed = shown.filter((line) => line.level === TRAFFIC_CLOSED.level);
    const colors = [
      ...TRAFFIC_LEVELS.map(({ token }) => resolveMapColor(token)),
      resolveMapColor(TRAFFIC_CLOSED.gapToken),
    ];
    type Props = LaneOffsetProps<TrafficLine>;
    return [
      ...freeLayers.map(
        ({ from, props }) =>
          new PathLayer<TrafficLine, Props>({
            ...props,
            visible: from <= detail,
            opacity: quiet ? QUIET_FREE : 1,
            widthScale,
            // The offset counts in line widths, and each half stays where it is.
            laneSpread: spread / widthScale,
            widthMinPixels: between(FREE_MIN_PX, spread),
          })
      ),
      new PathLayer<TrafficLine, Props>({
        ...shared,
        id: "traffic-overlay-edge",
        data: shown,
        opacity: quiet ? QUIET_SLOW : 1,
        getColor: resolveMapColor(CASING_TOKEN),
        getWidth: (line) => line.widthMeters * EDGE_SCALE,
        getLaneOffset: (line) => line.offset / EDGE_SCALE,
        widthScale,
        laneSpread: spread / widthScale,
        widthMinPixels: between(SLOW_MIN_PX, spread) * EDGE_SCALE,
      }),
      new PathLayer<TrafficLine, Props>({
        ...shared,
        id: "traffic-overlay",
        data: shown,
        opacity: quiet ? QUIET_SLOW : 1,
        getColor: (line) => colors[line.level - 1],
        getWidth: (line) => line.widthMeters,
        getLaneOffset: (line) => line.offset,
        widthScale,
        laneSpread: spread / widthScale,
        widthMinPixels: between(SLOW_MIN_PX, spread),
      }),
      new PathLayer<TrafficLine, Props & PathStyleExtensionProps<TrafficLine>>({
        ...shared,
        id: "traffic-overlay-closed",
        visible: closed.length > 0,
        data: closed,
        opacity: quiet ? QUIET_SLOW : 1,
        capRounded: false,
        extensions: [laneOffset, bands],
        getDashArray: BANDS,
        getColor: resolveMapColor(TRAFFIC_CLOSED.token),
        getWidth: (line) => line.widthMeters,
        getLaneOffset: (line) => line.offset,
        widthScale,
        laneSpread: spread / widthScale,
        widthMinPixels: between(SLOW_MIN_PX, spread),
      }),
    ];
  }, [free, freeLayers, slow, detail, spread, widthScale, quiet]);

  useRegisterLayers("traffic-overlay", layers);

  // Nothing to explain while a replay or a network on its way leaves the roads bare.
  if (free.length === 0 && slow.length === 0) return null;
  return renderInSlot(legendSlot ?? slot, "traffic", <TrafficLegend />);
}
