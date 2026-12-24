import { useEffect, useState } from "react";
import client from "@/utils/client";
import { loadAndResync } from "@/utils/loadAndResync";
import type { ClockState, SimulationStatus, VehicleDTO } from "@/types";
import type { ResetPayload } from "@/utils/wsTypes";
import { anchorSimulatedTime } from "@/lib/simulatedTime";
import { analyticsStore } from "./analyticsStore";
import type { AnalyticsSnapshot } from "./analyticsStore";

interface UseSimulationConnectionOptions {
  /** Replace the vehicle list (initial load, reconnect resync, reset). */
  setVehicles: (vehicles: VehicleDTO[]) => void;
  /**
   * Called when the simulation resets so the caller can clear local UI state
   * (selection, destination, ...). Must be referentially stable.
   */
  onReset: (data: ResetPayload) => void;
}

/**
 * Owns the WebSocket lifecycle and connection-level state: connected flag,
 * simulation status, analytics feed, and full-state resync on (re)connect.
 *
 * Extracted from App.tsx — behavior preserved verbatim.
 */
export function useSimulationConnection({ setVehicles, onReset }: UseSimulationConnectionOptions) {
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<SimulationStatus>({
    interval: 0,
    running: false,
    ready: false,
  });

  useEffect(
    () =>
      loadAndResync(async () => {
        const response = await client.getVehicles();
        if (response.error) {
          console.error("Failed to fetch vehicles:", response.error);
          return false;
        }
        if (response.data) setVehicles(response.data);
        return true;
      }),
    [setVehicles]
  );

  useEffect(() => {
    // Register named handlers so cleanup can remove exactly these — passing no
    // handler to off* deletes the whole handler set for that event type, which
    // would also wipe handlers other hooks (e.g. useDirections) registered for
    // the shared "connect"/"reset" events.
    const handleConnect = () => {
      setConnected(true);
      analyticsStore.clear();
    };
    const handleDisconnect = () => setConnected(false);
    const handleAnalytics = (snapshot: AnalyticsSnapshot) => analyticsStore.push(snapshot);
    let running = false;
    const handleStatus = (data: SimulationStatus) => {
      running = data.running;
      anchorSimulatedTime(data.clock, running);
      setStatus(data);
    };
    const handleClock = (clock: ClockState) => anchorSimulatedTime(clock, running);
    const handleReset = (data: ResetPayload) => {
      setVehicles(data.vehicles);
      onReset(data);
    };

    client.onConnect(handleConnect);
    client.onDisconnect(handleDisconnect);
    client.onAnalytics(handleAnalytics);
    client.onStatus(handleStatus);
    client.onClock(handleClock);
    client.onReset(handleReset);
    const stopResync = loadAndResync(async () => {
      const { data } = await client.getStatus();
      if (data) handleStatus(data);
      return data !== undefined;
    });

    client.connectWebSocket();
    return () => {
      stopResync();
      client.offConnect(handleConnect);
      client.offDisconnect(handleDisconnect);
      client.offAnalytics(handleAnalytics);
      client.offStatus(handleStatus);
      client.offClock(handleClock);
      client.offReset(handleReset);
      client.disconnect();
    };
  }, [setVehicles, onReset]);

  return { connected, status };
}
