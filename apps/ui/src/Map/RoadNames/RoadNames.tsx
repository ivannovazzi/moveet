import { useEffect, useMemo, useRef, useState } from "react";
import { TextLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import type { RoadNetwork } from "@/types";
import client from "@/utils/client";
import { useMapContext } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { resolveMapColor } from "@/lib/mapColor";
import {
  CASING_TOKEN,
  LABEL_PRIORITY,
  LABEL_TOKEN,
  labelFontFamily,
  mapLabelProps,
  useBeatenLabels,
  type LabelItem,
} from "@/lib/mapLabels";
import { useSettledZoom } from "../hooks/useSettledZoom";
import { headPosition, signalHeads } from "../Signals/signalHeads";
import { NAME_FONT_SIZE, NAME_FONT_WEIGHT, letterMiddles } from "./letters";
import { createNameSource, type NameSource, type SignalSpots } from "./nameSource";
import {
  FADE_ZOOM,
  nameFontSettings,
  RoadNamesLayer,
  type RoadNamesLayerProps,
} from "./RoadNameLayer";
import {
  curveAt,
  FIRST_ZOOM,
  nameSizePx,
  toLngLat,
  toWorld,
  type GeoBox,
  type PlacedName,
} from "./placement";

/** From here in, the main roads carry their names. */
export const ROAD_NAMES_MIN_ZOOM = FIRST_ZOOM - FADE_ZOOM;

/** Names sit back from what moves: a little fainter than the other labels. */
const NAME_ALPHA = 240;
const HALO_ALPHA = 170;
/** How far beyond the view names are fetched, as a share of its size. */
const AREA_MARGIN = 0.5;
/** And how many zoom levels ahead. */
const ZOOM_AHEAD = 1;

const NO_LAYERS: Layer[] = [];
const NO_NAMES: PlacedName[] = [];
const NO_ITEMS: LabelItem[] = [];

interface Area {
  box: GeoBox;
  zoom: number;
}

/** What to fetch names for: kept until the view leaves it, or zooms in close to its end. */
function useArea(active: boolean): Area | null {
  const { getBoundingBox, getZoom } = useMapContext();
  const last = useRef<Area | null>(null);
  if (!active) return null;
  const [[west, south], [east, north]] = getBoundingBox();
  const zoom = getZoom();
  const area = last.current;
  const inside =
    area &&
    west >= area.box.west &&
    east <= area.box.east &&
    south >= area.box.south &&
    north <= area.box.north;
  if (!inside || zoom > area.zoom - ZOOM_AHEAD / 2 || zoom < area.zoom - 2 * ZOOM_AHEAD) {
    const lng = (east - west) * AREA_MARGIN;
    const lat = (north - south) * AREA_MARGIN;
    last.current = {
      zoom: zoom + ZOOM_AHEAD,
      box: { west: west - lng, south: south - lat, east: east + lng, north: north + lat },
    };
  }
  return last.current;
}

async function signalSpots(network: RoadNetwork): Promise<SignalSpots> {
  const { data } = await client.getSignals();
  const signals = data?.signals ?? [];
  return {
    lights: signalHeads(signals, data?.driveSide ?? "right", network).map(headPosition),
    markers: signals.map(({ position: [lat, lng] }) => [lng, lat]),
  };
}

function useNameSource(network: RoadNetwork, active: boolean): NameSource | null {
  const [source, setSource] = useState<NameSource | null>(null);
  // Once for a network, and kept when the view goes further out.
  const [wanted, setWanted] = useState(active);
  if (active && !wanted) setWanted(true);

  useEffect(() => {
    if (!wanted) return;
    let made: NameSource | null = null;
    let stale = false;
    const font = `${NAME_FONT_WEIGHT} ${NAME_FONT_SIZE}px ${labelFontFamily()}`;
    // Letters are measured, so their font has to be there.
    Promise.all([signalSpots(network), document.fonts?.load(font).catch(() => [])]).then(
      ([spots]) => {
        if (stale) return;
        made = createNameSource(network, spots);
        setSource(made);
      }
    );
    return () => {
      stale = true;
      made?.close();
      setSource(null);
    };
  }, [network, wanted]);

  return source;
}

/** Boxes of a few letters each along `name`, to keep other labels off it. */
function labelItems(name: PlacedName, zoom: number, bearing: number): LabelItem[] {
  const size = nameSizePx(zoom) * name.scale;
  const width = (letterMiddles(name.text).width * size) / 2 ** zoom;
  const count = Math.max(1, Math.round(name.text.length / 4));
  const [x, y] = toWorld(...name.position);
  return Array.from({ length: count }, (_, i) => {
    const [fromX, fromY] = curveAt(name, width * (i / count - 0.5));
    const [toX, toY] = curveAt(name, width * ((i + 1) / count - 0.5));
    return {
      id: `${name.id}#${i}`,
      position: toLngLat(x + (fromX + toX) / 2, y + (fromY + toY) / 2),
      text: name.text.slice(0, Math.ceil(name.text.length / count)),
      size,
      priority: LABEL_PRIORITY.roadName,
      angle: (Math.atan2(toY - fromY, toX - fromX) * 180) / Math.PI + bearing,
      group: "road-names",
    };
  });
}

/** Street names along the roads, at street zoom. */
export default function RoadNames({ network }: { network: RoadNetwork }) {
  const { viewport, viewState, getZoom } = useMapContext();
  const { settledZoom } = useSettledZoom(getZoom());
  const active = getZoom() >= ROAD_NAMES_MIN_ZOOM;
  const area = useArea(active);
  const source = useNameSource(network, active);
  const bearing = Math.round((viewState?.bearing ?? 0) / 5) * 5;

  const [names, setNames] = useState(NO_NAMES);
  useEffect(() => {
    if (!source) return setNames(NO_NAMES);
    if (!area) return;
    let stale = false;
    source.within(area.box, area.zoom).then((found) => {
      if (!stale) setNames(found);
    });
    return () => {
      stale = true;
    };
  }, [source, area]);

  const items = useMemo(() => {
    if (!active) return NO_ITEMS;
    return names
      .filter(({ minZoom }) => minZoom <= settledZoom)
      .flatMap((name) => labelItems(name, settledZoom, bearing));
  }, [active, names, settledZoom, bearing]);
  const beaten = useBeatenLabels("road-names", items, viewport, settledZoom);
  const hidden = useMemo(
    () => new Set([...beaten].map((id) => id.slice(0, id.lastIndexOf("#")))),
    [beaten]
  );

  const layers = useMemo(() => {
    if (!active || names.length === 0) return NO_LAYERS;
    const letters: RoadNamesLayerProps = {
      names,
      hidden,
      textColor: resolveMapColor(LABEL_TOKEN, NAME_ALPHA),
      haloColor: resolveMapColor(CASING_TOKEN, HALO_ALPHA),
    };
    return [
      new TextLayer<PlacedName>({
        ...mapLabelProps(),
        id: "road-names",
        data: names,
        getPosition: (name) => name.position,
        getText: (name) => name.text,
        fontWeight: NAME_FONT_WEIGHT,
        fontSettings: nameFontSettings,
        characterSet: "auto",
        // Lies on the ground with the road. A building does not hide it.
        parameters: { depthCompare: "always", depthWriteEnabled: false },
        pickable: false,
        _subLayerProps: { characters: { type: RoadNamesLayer, ...letters } },
      }),
    ];
  }, [active, names, hidden]);

  useRegisterLayers("road-names", layers);

  return null;
}
