import { useEffect, useRef, useState } from "react";
import { useFollowing } from "@/components/Map/follow";
import { nextCoverage } from "@/lib/viewportCoverage";
import { signalsSubscribed, useSignalsWanted } from "@/Map/Signals/signalsStore";
import client from "@/utils/client";
import { useReconnect } from "./useReconnect";
import type { BoundingBox, SubscribeFilter } from "@moveet/shared-types";

/** Changes this close together go out as one, ms. */
const COALESCE_MS = 100;

/**
 * Tells the simulator what to send: every move of the vehicles around the
 * visible part of the map, now and then where the others are, and the signals
 * while they are shown. Sends it again on every reconnect, which the server
 * starts without a filter.
 *
 * The vehicle the map follows is asked for by name. The area goes with the map, and
 * the map with where the vehicle is drawn, which is behind where it is reported. At
 * a fast clock that is further than the area reaches, and it would never be drawn.
 *
 * Hidden fleets and types are no part of it. They are left off the map but stay
 * in the list and the counts, which have to be right for them as well.
 *
 * `wholeMap` asks for every move everywhere, for what adds up over time: heat that
 * was only collected in view would be missing after zooming out.
 *
 * A change is sent a fixed time after it was made, whatever follows. Waiting for
 * the changes to end would leave a map that is being panned, or that follows a
 * vehicle, without vehicles in the part that comes into view.
 */
export function useSubscribeFilter(bbox: BoundingBox | null, wholeMap = false): void {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const send = useRef(() => {});
  const coverage = useRef<BoundingBox | null>(null);
  coverage.current = nextCoverage(coverage.current, bbox);
  const area = wholeMap ? null : coverage.current;
  const followed = useFollowing();
  const signals = useSignalsWanted();
  const [connects, setConnects] = useState(0);
  /** The connection the signal channel was last opened on; null while closed. */
  const signalsOpenOn = useRef<number | null>(null);

  useReconnect(() => setConnects((count) => count + 1));

  useEffect(() => {
    send.current = () => {
      timer.current = undefined;
      const filter: SubscribeFilter = {
        ...(area && { bbox: area, outside: true }),
        ...(area && followed !== null && { follow: followed }),
        ...(signals && { signals }),
      };
      client.subscribe(Object.keys(filter).length > 0 ? filter : null);
      // Only when the channel opens: it covers the whole map, so moving the
      // view leaves nothing to catch up on.
      if (signals && signalsOpenOn.current !== connects) signalsSubscribed();
      signalsOpenOn.current = signals ? connects : null;
    };
    timer.current ??= setTimeout(() => send.current(), COALESCE_MS);
  }, [area, followed, signals, connects]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    []
  );
}
