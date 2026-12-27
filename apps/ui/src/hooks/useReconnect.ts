import { useEffect, useRef } from "react";
import client from "@/utils/client";

/** Calls back each time the simulator answers again after its connection was lost. */
export function watchReconnects(onReconnect: () => void): () => void {
  let lost = false;
  return client.onConnectionStateChange(({ state }) => {
    if (state !== "connected") {
      lost = true;
    } else if (lost) {
      lost = false;
      onReconnect();
    }
  });
}

/** `watchReconnects` for as long as the component is mounted. */
export function useReconnect(onReconnect: () => void): void {
  const latest = useRef(onReconnect);
  latest.current = onReconnect;

  useEffect(() => watchReconnects(() => latest.current()), []);
}
