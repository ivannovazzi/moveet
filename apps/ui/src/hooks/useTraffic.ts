import { useEffect, useState } from "react";
import type { TrafficChanges, TrafficRoad, TrafficSnapshot } from "@moveet/shared-types";
import client from "@/utils/client";
import { loadAndResync } from "@/utils/loadAndResync";

/** The traffic on the roads, as last heard from the simulator. */
export interface Traffic {
  /** Number of roads in the network `way` refers to. */
  ways: number;
  driveSide: TrafficSnapshot["driveSide"];
  /** Everything the snapshot listed. The same array until the next snapshot. */
  known: readonly TrafficRoad[];
  /** What each piece of road shows now, by {@link pieceKey}. */
  roads: ReadonlyMap<string, TrafficRoad>;
}

const pieceKey = ([way, from, to]: TrafficRoad) => `${way}:${from}:${to}`;

function withChanges(
  roads: ReadonlyMap<string, TrafficRoad>,
  changes: readonly TrafficRoad[]
): Map<string, TrafficRoad> {
  const next = new Map(roads);
  for (const road of changes) {
    if (road[3] === 0) next.delete(pieceKey(road));
    else next.set(pieceKey(road), road);
  }
  return next;
}

/**
 * Reads `GET /traffic` once and keeps it up to date from the `traffic` channel,
 * which carries only what changed. When a frame is missing it reads again.
 * Null while there is nothing to show.
 */
export function useTraffic(): Traffic | null {
  const [traffic, setTraffic] = useState<Traffic | null>(null);

  useEffect(() => {
    /** The last frame that is in, or null while a snapshot is on its way. */
    let seq: number | null = null;
    /** Frames that came in the meantime. */
    let early: TrafficChanges[] = [];
    let request = 0;

    const load = async (): Promise<boolean> => {
      const mine = ++request;
      seq = null;
      early = [];
      const { data, error } = await client.getTraffic().catch((e) => ({
        data: undefined,
        error: e instanceof Error ? e.message : "Unknown",
      }));
      if (mine !== request) return true;
      if (!data) {
        console.warn("useTraffic: failed to fetch traffic", error);
        setTraffic(null);
        return false;
      }
      seq = data.seq;
      setTraffic({
        ways: data.ways,
        driveSide: data.driveSide,
        known: data.roads,
        roads: withChanges(new Map(), data.roads),
      });
      const missed = early;
      early = [];
      for (const frame of missed) onTraffic(frame);
      return true;
    };

    const onTraffic = (frame: TrafficChanges) => {
      if (seq === null) {
        early.push(frame);
        return;
      }
      if (frame.seq <= seq) return;
      if (frame.seq > seq + 1) {
        void load();
        return;
      }
      seq = frame.seq;
      setTraffic((now) => now && { ...now, roads: withChanges(now.roads, frame.roads) });
    };

    const onReset = () => void load();
    client.onTraffic(onTraffic);
    client.onReset(onReset);
    const stop = loadAndResync(load);
    return () => {
      request++;
      stop();
      client.offReset(onReset);
      client.offTraffic(onTraffic);
    };
  }, []);

  return traffic;
}
