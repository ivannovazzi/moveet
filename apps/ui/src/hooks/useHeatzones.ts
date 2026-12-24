import { useHeatZoneContext } from "@/data/useData";
import type { Heatzone } from "@/types";
import client from "@/utils/client";
import { loadAndResync } from "@/utils/loadAndResync";
import { useEffect } from "react";

export function useHeatzones() {
  const { heatzones, setHeatzones } = useHeatZoneContext();

  useEffect(() => {
    const stopResync = loadAndResync(() =>
      client
        .getHeatzones()
        .then(({ data }) => {
          if (data) setHeatzones(data);
          return data !== undefined;
        })
        .catch((err) => {
          console.error("Failed to load heatzones:", err);
          return false;
        })
    );

    const handler = (heatzones: Heatzone[]) => {
      setHeatzones(heatzones);
    };
    client.onHeatzones(handler);

    return () => {
      stopResync();
      client.offHeatzones(handler);
    };
  }, [setHeatzones]);

  return heatzones;
}
