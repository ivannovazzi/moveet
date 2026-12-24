import { useEffect, useState } from "react";
import client from "@/utils/client";
import { announceWorldChange } from "@/data/worldChange";
import { loadAndResync } from "@/utils/loadAndResync";
import { toast } from "@/lib/toast";
import type { ClockState, SimulationStatus, VehicleDTO } from "@/types";
import type { ResetPayload } from "@/utils/wsTypes";
import { anchorSimulatedTime } from "@/lib/simulatedTime";
import { analyticsStore } from "./analyticsStore";
import type { AnalyticsSnapshot } from "./analyticsStore";

/** Long enough to read what is gone. */
const NEW_RUN_NOTICE_MS = 12_000;

interface UseSimulationConnectionOptions {
  /** Replace the vehicle list (initial load, reconnect resync, reset). */
  setVehicles: (vehicles: VehicleDTO[]) => void;
  /**
   * Called when the simulation resets, or turns out to have restarted, so the
   * caller can clear local UI state (selection, destination, ...). Must be
   * referentially stable.
   */
  onReset: () => void;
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
    const startOver = () => {
      onReset();
      announceWorldChange("new-run");
    };
    /** The simulator this page last heard from, and the resets it knows about. */
    let known: { instanceId: string; resets: number } | undefined;
    // No message reaches a page that was disconnected when the simulator
    // restarted or was reset. The first status after it tells: a connection
    // that merely dropped comes back to the same instance and the same count.
    const noticeNewRun = ({ instanceId, resets = 0 }: SimulationStatus) => {
      if (instanceId === undefined) return;
      const before = known;
      const same = before?.instanceId === instanceId;
      known = { instanceId, resets: same ? Math.max(before.resets, resets) : resets };
      if (!before || (same && resets <= before.resets)) return;
      startOver();
      toast.info(
        same
          ? "The simulation was reset while this page was disconnected. The last run and its jobs are gone."
          : "The simulator restarted. The last run and its jobs are gone, and so are the heat zones and incidents it had not saved.",
        { duration: NEW_RUN_NOTICE_MS }
      );
    };
    const handleStatus = (data: SimulationStatus) => {
      running = data.running;
      anchorSimulatedTime(data.clock, running);
      setStatus(data);
      noticeNewRun(data);
    };
    const handleClock = (clock: ClockState) => anchorSimulatedTime(clock, running);
    const handleReset = (data: ResetPayload) => {
      if (known) known.resets += 1;
      setVehicles(data.vehicles);
      startOver();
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
