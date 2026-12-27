import { useEffect, useMemo, useRef, useState } from "react";
import type { Layer } from "@deck.gl/core";
import type { SignalDTO, SignalsDTO, SignalUpdate } from "@moveet/shared-types";
import client from "@/utils/client";
import { useMapRevision } from "@/data/mapRevision";
import { useNetworkContext } from "@/data/useData";
import { useMapContext } from "@/components/Map/hooks";
import { useRegisterLayers } from "@/components/Map/hooks/useDeckLayers";
import { useMapLight } from "@/components/Map/light";
import { useReconnect } from "@/hooks/useReconnect";
import { useSettledZoom } from "../hooks/useSettledZoom";
import { SignalMeshLayer } from "./SignalMeshLayer";
import SignalMarkers from "./SignalMarkers";
import {
  applyUpdates,
  headAngle,
  headColor,
  headPosition,
  signalHeads,
  signalJunctions,
  type SignalHead,
  type SignalStates,
} from "./signalHeads";
import { createSignalMesh, lampOf, SIGNALS_FADE, signalOpacity } from "./signalMesh";
import { setSignalsStatus, setSignalsWanted, useSignalsSubscribed } from "./signalsStore";

/** From here in the live channel is open: a little before there is a light to see. */
export const SIGNALS_MIN_ZOOM = SIGNALS_FADE.from - 0.25;
/**
 * From here in each signal has a marker, until the lights take over. Half a level
 * before the first POIs, or a whole town would open without them.
 */
export const MARKERS_MIN_ZOOM = 12;

const NO_LAYERS: Layer[] = [];
const NO_HEADS: SignalHead[] = [];
const NO_SIGNALS: SignalDTO[] = [];
const NO_STATES: SignalStates = new Map();

/**
 * The traffic signals as traffic lights in 3D, one per approach and showing its
 * state, in proportion to the vehicles beside them. Further out, where a vehicle
 * is hardly more than a dot, each signal fades into a marker for its main road.
 *
 * Mounted while its key is on. The markers only need to know the plans of the signals,
 * which are asked for once per map: the `signals` channel is opt-in, and only wanted
 * while there are lights to see.
 */
export default function SignalsLayer() {
  const { getZoom } = useMapContext();
  const zoom = getZoom();
  const { settledZoom } = useSettledZoom(zoom);
  const active = zoom >= SIGNALS_MIN_ZOOM;
  const light = useMapLight();
  const mapRevision = useMapRevision();
  const subscribed = useSignalsSubscribed();
  const { network } = useNetworkContext();
  const [loaded, setLoaded] = useState<Pick<SignalsDTO, "signals" | "driveSide"> | null>(null);
  const [states, setStates] = useState<SignalStates>(NO_STATES);
  const [resets, setResets] = useState(0);
  const world = `${mapRevision}|${resets}`;
  const loadedWorld = useRef<string | null>(null);
  /** The changes that came in since a load began; null while none is under way. */
  const sinceLoad = useRef<SignalUpdate[] | null>(null);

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
    const onSignals = (updates: SignalUpdate[]) => {
      sinceLoad.current?.push(...updates);
      setStates((now) => applyUpdates(now, updates));
    };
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
    sinceLoad.current = [];
    client.getSignals().then(({ data }) => {
      if (stale) return;
      const signals = data?.signals ?? [];
      loadedWorld.current = data ? world : null;
      setLoaded(data ?? null);
      setStates(
        applyUpdates(new Map(signals.map(({ id, state }) => [id, state])), sinceLoad.current ?? [])
      );
      sinceLoad.current = null;
      if (!data) setSignalsStatus("idle");
      else if (data.model !== "realistic") setSignalsStatus("simple");
      else setSignalsStatus(signals.length > 0 ? "ready" : "none");
    });
    return () => {
      stale = true;
    };
  }, [active, subscribed, world]);

  // The roads say where the kerb is, and may come after the signals.
  const heads = useMemo<SignalHead[]>(
    () => (loaded ? signalHeads(loaded.signals, loaded.driveSide, network) : NO_HEADS),
    [loaded, network]
  );
  const marked = useMemo<SignalDTO[]>(() => {
    if (!loaded) return NO_SIGNALS;
    const junctions = signalJunctions(loaded.signals, heads, network);
    return loaded.signals.map((signal, i) => {
      const [lng, lat] = junctions[i];
      return { ...signal, position: [lat, lng] };
    });
  }, [loaded, heads, network]);

  // Once, and not per change of state: a new mesh is a new model on the GPU.
  const mesh = useMemo(() => (active ? createSignalMesh() : null), [active]);
  // As a trigger the states go in an array: deck.gl compares a trigger by its keys,
  // and a `Map` has none, so it would take every one for the same as the last.
  const layers = useMemo(() => {
    if (!mesh || heads.length === 0) return NO_LAYERS;
    return [
      new SignalMeshLayer({
        id: "traffic-signals",
        data: heads,
        mesh,
        light,
        side: heads[0].side,
        getPosition: (head) => headPosition(head),
        getOrientation: (head) => [0, headAngle(head), 0],
        getLit: (head) => lampOf(headColor(head, states)),
        pickable: false,
        updateTriggers: { getLit: [states] },
      }),
    ];
  }, [mesh, light, heads, states]);

  useRegisterLayers("traffic-signals", layers);

  return (
    <SignalMarkers
      signals={marked}
      zoom={settledZoom}
      visible={zoom >= MARKERS_MIN_ZOOM && zoom < SIGNALS_FADE.to}
      opacity={1 - signalOpacity(zoom)}
    />
  );
}
