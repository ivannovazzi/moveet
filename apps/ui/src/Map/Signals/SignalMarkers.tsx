import { useMemo } from "react";
import { IconLayer } from "@deck.gl/layers";
import { SIGNAL_GLYPH } from "@/components/Icons";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { CASING_TOKEN } from "@/lib/mapLabels";
import { ANCHOR_MARKER_PX } from "../POI/categories";
import { createMarkerAtlas } from "../POI/iconAtlas";
import { metersPerPixelAt } from "../Vehicle/vehicleAppearance";
import { thinOut } from "./thinOut";

/** Where a signal is, `[lng, lat]`. */
export type SignalSpot = [number, number];

const NO_SPOTS: SignalSpot[] = [];
const FADE_DURATION_MS = 500;
/** Room for one more marker between two of them. */
const SPACING_PX = 2 * ANCHOR_MARKER_PX;

/**
 * A marker per signal, in the style of the POIs, for the zooms at which the
 * signal heads have no room yet. It is neutral, because the approaches of one
 * signal show different colours.
 */
export default function SignalMarkers({
  spots,
  zoom,
  visible,
}: {
  spots: SignalSpot[];
  /** The settled zoom: the markers are thinned out for it. */
  zoom: number;
  visible: boolean;
}) {
  const atlas = useMemo(
    () => createMarkerAtlas(["signal"], () => ({ token: CASING_TOKEN, glyph: SIGNAL_GLYPH })),
    []
  );
  const shown = useMemo(
    () =>
      visible && spots.length > 0
        ? thinOut(spots, SPACING_PX * metersPerPixelAt(zoom, spots[0][1]))
        : NO_SPOTS,
    [spots, zoom, visible]
  );

  // Always a layer, also without data: the fade-in needs one to start from.
  const layers = useMemo(
    () => [
      new IconLayer<SignalSpot>({
        ...atlas,
        id: "signal-markers",
        data: shown,
        getPosition: (spot) => spot,
        getIcon: () => "signal",
        getSize: ANCHOR_MARKER_PX,
        sizeUnits: "pixels",
        getColor: [255, 255, 255, 255],
        // A click goes to what is under it: there is nothing to open.
        pickable: false,
        transitions: {
          getColor: {
            duration: FADE_DURATION_MS,
            enter: (value: number[]) => [value[0], value[1], value[2], 0],
          },
        },
      }),
    ],
    [atlas, shown]
  );

  useRegisterLayers("signal-markers", layers);

  return null;
}
