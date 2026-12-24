import { useEffect, useState } from "react";
import client from "@/utils/client";

/**
 * Whether the simulator has an external dispatcher to hand jobs to. Null until
 * it has answered. Asked again on reconnect, because it is configured when the
 * simulator starts.
 */
export function useExternalDispatcher(): boolean | null {
  const [configured, setConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    let mounted = true;
    const ask = async () => {
      const { data } = await client.getDispatch();
      if (mounted && data) setConfigured(data.external !== null);
    };
    void ask();
    client.onConnect(ask);
    return () => {
      mounted = false;
      client.offConnect(ask);
    };
  }, []);

  return configured;
}
