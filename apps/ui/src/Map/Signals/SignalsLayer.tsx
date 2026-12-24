import { useEffect, useMemo, useState } from "react";
import { IconLayer } from "@deck.gl/layers";
import type { Layer } from "@deck.gl/core";
import type { SignalUpdate } from "@moveet/shared-types";
import client from "@/utils/client";
import { useMapRevision } from "@/data/mapRevision";
import { useMapContext } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { FLAT_ON_GROUND } from "@/components/Map/flatOnGround";
import { useSettledZoom } from "../hooks/useSettledZoom";
import { metersPerPixelAt } from "../Vehicle/vehicleAppearance";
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
const HEAD_SIZE_PX = 22;

const NO_LAYERS: Layer[] = [];
const NO_HEADS: SignalHead[] = [];
const NO_STATES: SignalStates = new Map();

/**
 * The traffic signals and what they show now, at street zoom.
 *
 * Mounted while its key is on. Further out than `SIGNALS_MIN_ZOOM` it asks for
 * nothing and draws nothing: the `signals` channel is opt-in, and only wanted
 * while there is a signal to look at.
 */
export default function SignalsLayer() {
  const { getZoom } = useMapContext();
  const active = getZoom() >= SIGNALS_MIN_ZOOM;
  const { settledZoom } = useSettledZoom(getZoom());
  const mapRevision = useMapRevision();
  const subscribed = useSignalsSubscribed();
  const [heads, setHeads] = useState<SignalHead[]>(NO_HEADS);
  const [states, setStates] = useState<SignalStates>(NO_STATES);
  const [resets, setResets] = useState(0);

  useEffect(() => {
    if (!active) return;
    setSignalsWanted(true);
    const onSignals = (updates: SignalUpdate[]) => setStates((now) => applyUpdates(now, updates));
    // A reset restarts the timeline, and can change the traffic model.
    const onReset = () => setResets((count) => count + 1);
    client.onSignals(onSignals);
    client.onReset(onReset);
    return () => {
      setSignalsWanted(false);
      client.offSignals(onSignals);
      client.offReset(onReset);
    };
  }, [active]);

  // The channel sends changes only, so the states are read once it is open:
  // read before, a change in between would be missed for a whole phase.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `subscribed`, `mapRevision` and `resets` are the refetch triggers.
  useEffect(() => {
    if (!active) return;
    let stale = false;
    client.getSignals().then(({ data }) => {
      if (stale) return;
      const signals = data?.signals ?? [];
      setHeads(data ? signalHeads(signals, data.driveSide) : NO_HEADS);
      setStates(new Map(signals.map(({ id, state }) => [id, state])));
      if (!data) setSignalsStatus("idle");
      else if (data.model !== "realistic") setSignalsStatus("simple");
      else setSignalsStatus(signals.length > 0 ? "ready" : "none");
    });
    return () => {
      stale = true;
    };
  }, [active, subscribed, mapRevision, resets]);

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

  return null;
}
