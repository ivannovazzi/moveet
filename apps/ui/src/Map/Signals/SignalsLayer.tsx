import { useEffect, useMemo, useRef, useState } from "react";
import { IconLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import type { SignalUpdate } from "@moveet/shared-types";
import client from "@/utils/client";
import { useMapRevision } from "@/data/mapRevision";
import { useMapContext } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useReconnect } from "@/hooks/useReconnect";
import { useSettledZoom } from "../hooks/useSettledZoom";
import { metersPerPixelAt } from "../Vehicle/vehicleAppearance";
import SignalMarkers, { type SignalSpot } from "./SignalMarkers";
import { createSignalAtlas } from "./signalAtlas";
import {
  applyUpdates,
  headAngle,
  headColor,
  headPosition,
  signalHeads,
  type SignalHead,
  type SignalStates,
} from "./signalHeads";
import { setSignalsStatus, setSignalsWanted, useSignalsSubscribed } from "./signalsStore";

/** From here in, a junction has room for a signal head per approach. */
export const SIGNALS_MIN_ZOOM = 15.5;
/**
 * From here in, and until there is room for the heads, each signal has a marker.
 * Half a level before the first POIs, or a whole town would open without them.
 */
export const MARKERS_MIN_ZOOM = 12;
const HEAD_SIZE_PX = 22;

const NO_LAYERS: Layer[] = [];
const NO_HEADS: SignalHead[] = [];
const NO_SPOTS: SignalSpot[] = [];
const NO_STATES: SignalStates = new Map();

/**
 * The traffic signals: a marker for each from further out, and at street zoom
 * what they show now.
 *
 * Mounted while its key is on. Further out than `SIGNALS_MIN_ZOOM` it only needs
 * to know where they are, which it asks once per map: the `signals` channel is
 * opt-in, and only wanted while there is a colour to look at.
 */
export default function SignalsLayer() {
  const { getZoom } = useMapContext();
  const active = getZoom() >= SIGNALS_MIN_ZOOM;
  const { settledZoom, isZooming } = useSettledZoom(getZoom());
  const mapRevision = useMapRevision();
  const subscribed = useSignalsSubscribed();
  const [heads, setHeads] = useState<SignalHead[]>(NO_HEADS);
  const [spots, setSpots] = useState<SignalSpot[]>(NO_SPOTS);
  const [states, setStates] = useState<SignalStates>(NO_STATES);
  const [resets, setResets] = useState(0);
  const world = `${mapRevision}|${resets}`;
  const loadedWorld = useRef<string | null>(null);

  // A reset restarts the timeline, and can change the traffic model. A simulator
  // that comes back may be another one.
  useReconnect(() => setResets((count) => count + 1));
  useEffect(() => {
    const onReset = () => setResets((count) => count + 1);
    client.onReset(onReset);
    return () => client.offReset(onReset);
  }, []);

  useEffect(() => {
    if (!active) return;
    setSignalsWanted(true);
    const onSignals = (updates: SignalUpdate[]) => setStates((now) => applyUpdates(now, updates));
    client.onSignals(onSignals);
    return () => {
      setSignalsWanted(false);
      client.offSignals(onSignals);
    };
  }, [active]);

  // The channel sends changes only, so the states are read once it is open:
  // read before, a change in between would be missed for a whole phase. The
  // markers need no states, and make do with what is loaded.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `subscribed` is a refetch trigger.
  useEffect(() => {
    if (!active && loadedWorld.current === world) return;
    let stale = false;
    client.getSignals().then(({ data }) => {
      if (stale) return;
      const signals = data?.signals ?? [];
      loadedWorld.current = data ? world : null;
      setSpots(signals.map(({ position: [lat, lng] }) => [lng, lat]));
      setHeads(data ? signalHeads(signals, data.driveSide) : NO_HEADS);
      setStates(new Map(signals.map(({ id, state }) => [id, state])));
      if (!data) setSignalsStatus("idle");
      else if (data.model !== "realistic") setSignalsStatus("simple");
      else setSignalsStatus(signals.length > 0 ? "ready" : "none");
    });
    return () => {
      stale = true;
    };
  }, [active, subscribed, world]);

  // Once, and not per change of state: a new atlas is a new image to decode.
  const atlas = useMemo(() => (active ? createSignalAtlas() : null), [active]);
  const layers = useMemo(() => {
    if (!atlas || heads.length === 0) return NO_LAYERS;
    const metersPerPixel = metersPerPixelAt(settledZoom, heads[0].stopLine[1]);
    return [
      new IconLayer<SignalHead>({
        ...atlas,
        ...FLAT_ON_GROUND,
        id: "traffic-signals",
        data: heads,
        getPosition: (head) => headPosition(head, metersPerPixel),
        getAngle: headAngle,
        getIcon: (head) => headColor(head, states),
        getSize: HEAD_SIZE_PX,
        sizeUnits: "pixels",
        // On the ground, turned with the map: the arrow points down its road.
        billboard: false,
        pickable: false,
        updateTriggers: { getIcon: states, getPosition: metersPerPixel },
      }),
    ];
  }, [atlas, heads, states, settledZoom]);

  useRegisterLayers("traffic-signals", layers);

  return (
    <SignalMarkers
      spots={spots}
      zoom={settledZoom}
      visible={!active && !isZooming && settledZoom >= MARKERS_MIN_ZOOM}
    />
  );
}
