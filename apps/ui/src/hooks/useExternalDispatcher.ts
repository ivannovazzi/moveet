import { useCallback, useEffect, useState } from "react";
import client from "@/utils/client";
import { useReconnect } from "./useReconnect";

/**
 * Whether the simulator has an external dispatcher to hand jobs to. Null until
 * it has answered. Asked again on reconnect, because it is configured when the
 * simulator starts.
 */
export function useExternalDispatcher(): boolean | null {
  const [configured, setConfigured] = useState<boolean | null>(null);

  const ask = useCallback(async () => {
    const { data } = await client.getDispatch();
    if (data) setConfigured(data.external !== null);
  }, []);

  useEffect(() => void ask(), [ask]);
  useReconnect(ask);

  return configured;
}
