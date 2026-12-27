import { useMemo } from "react";
import type { SignalDTO } from "@moveet/shared-types";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { resolveMapColor } from "@/lib/mapColor";
import { CASING_TOKEN } from "@/lib/mapLabels";
import { metersPerPixelAt } from "../Vehicle/vehicleAppearance";
import { RING_MARKER_RADIUS_PX, SignalRingLayer, type SignalRingPalette } from "./SignalRingLayer";
import { commonCycle, signalTiming, type SignalTiming } from "./signalPhase";
import { thinOut } from "./thinOut";

interface Marker {
  position: [lng: number, lat: number];
  timing: SignalTiming;
}

const NO_MARKERS: Marker[] = [];
const FADE_DURATION_MS = 500;
/** Room for one more marker between two of them. */
const SPACING_PX = 4 * RING_MARKER_RADIUS_PX;

function color(token: string): [number, number, number] {
  const [r, g, b] = resolveMapColor(token);
  return [r / 255, g / 255, b / 255];
}

const ringPalette = (): SignalRingPalette => ({
  red: color("var(--color-status-error)"),
  amber: color("var(--color-status-warn)"),
  green: color("var(--color-status-ok)"),
  neutral: color("var(--color-status-idle)"),
  disc: color(CASING_TOKEN),
  ink: [1, 1, 1],
});

/**
 * A marker per signal, for the zooms at which the signal heads have no room yet.
 * The approaches of one signal show different colours: its ring is for the main
 * road.
 */
export default function SignalMarkers({
  signals,
  zoom,
  visible,
  opacity,
}: {
  signals: readonly SignalDTO[];
  /** The settled zoom: the markers are thinned out for it. */
  zoom: number;
  visible: boolean;
  /** They fade as the lights take over. */
  opacity: number;
}) {
  const palette = useMemo(ringPalette, []);
  const markers = useMemo(
    () =>
      signals.map(
        (signal): Marker => ({
          position: [signal.position[1], signal.position[0]],
          timing: signalTiming(signal),
        })
      ),
    [signals]
  );
  const wrapSeconds = useMemo(() => commonCycle(markers.map(({ timing }) => timing)), [markers]);
  const shown = useMemo(
    () =>
      visible && markers.length > 0
        ? thinOut(markers, SPACING_PX * metersPerPixelAt(zoom, markers[0].position[1]))
        : NO_MARKERS,
    [markers, zoom, visible]
  );

  // Always a layer, also without data: the fade-in needs one to start from.
  const layers = useMemo(
    () => [
      new SignalRingLayer<Marker>({
        id: "signal-markers",
        data: shown,
        opacity,
        getPosition: ({ position }) => position,
        getTiming: ({ timing }) => timing,
        wrapSeconds,
        palette,
        getFillColor: [255, 255, 255, 255],
        // A click goes to what is under it: there is nothing to open.
        pickable: false,
        transitions: {
          getFillColor: {
            duration: FADE_DURATION_MS,
            enter: (value: number[]) => [value[0], value[1], value[2], 0],
          },
        },
      }),
    ],
    [palette, wrapSeconds, shown, opacity]
  );

  useRegisterLayers("signal-markers", layers);

  return null;
}
