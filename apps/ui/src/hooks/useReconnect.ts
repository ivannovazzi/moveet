import { useEffect, useRef } from "react";
import client from "@/utils/client";

/** Calls back each time the simulator answers again after its connection was lost. */
export function useReconnect(onReconnect: () => void): void {
  const latest = useRef(onReconnect);
  latest.current = onReconnect;

  useEffect(() => {
    let lost = false;
    return client.onConnectionStateChange(({ state }) => {
      if (state !== "connected") {
        lost = true;
      } else if (lost) {
        lost = false;
        latest.current();
      }
    });
  }, []);
}
