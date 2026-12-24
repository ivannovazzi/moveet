import { useState, useEffect } from "react";
import client from "@/utils/client";
import type { TrafficEdge } from "@/types";

export function useTraffic() {
  const [edges, setEdges] = useState<TrafficEdge[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    client
      .getTraffic()
      .then((res) => {
        if (res.error) {
          console.warn("useTraffic: failed to fetch traffic", res.error);
          return;
        }
        if (res.data) setEdges(res.data);
      })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : "Unknown error";
        console.warn("useTraffic: failed to fetch traffic", msg);
      })
      .finally(() => setLoading(false));

    const handler = (data: TrafficEdge[]) => setEdges(data);
    client.onTraffic(handler);

    // Nothing is broadcast for a road that lost its traffic to a reset, so the
    // last run's colours stayed on the map until the next one painted over them.
    const onReset = () => {
      setEdges([]);
      client.getTraffic().then((res) => {
        if (res.data) setEdges(res.data);
      });
    };
    client.onReset(onReset);

    return () => {
      client.offReset(onReset);
      client.offTraffic(handler);
    };
  }, []);

  return { edges, loading };
}
