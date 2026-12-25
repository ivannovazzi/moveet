import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { isSilentDevice, type StandingReason } from "@moveet/shared-types";
import type { StatusTone } from "@/Dock/DockPanelKit";
import { MARK_PARKED, type VehicleMark } from "@/lib/conditions";
import type { DeviceFaultInfo, ReplayStatus } from "@/types";
import { useStaleSince } from "./staleData";

/**
 * What a vehicle is doing, in the one word every surface uses for it.
 *
 * Speed alone does not say: a vehicle keeps its last speed while the simulation
 * or a replay is paused, and has none before the first start.
 */
export type VehicleStatus = "unknown" | "offline" | "parked" | "paused" | "moving" | "idle";

export const VEHICLE_STATUS_LABEL: Record<VehicleStatus, string> = {
  unknown: "Unknown",
  offline: "Offline",
  parked: "Parked",
  paused: "Paused",
  moving: "Moving",
  idle: "Idle",
};

const STANDING_LABEL: Record<StandingReason, string> = {
  signal: "At a signal",
  queue: "In a queue",
  give_way: "Giving way",
  turning: "Turning round",
  closure: "Road closed",
  joining: "Joining traffic",
  destination: "At destination",
  no_route: "No route",
};

/** The status in words. For an idle vehicle that is why it stands, when the simulator says. */
export function statusLabel(
  { standing }: { standing?: StandingReason },
  status: VehicleStatus
): string {
  return status === "idle" && standing ? STANDING_LABEL[standing] : VEHICLE_STATUS_LABEL[status];
}

export const VEHICLE_STATUS_TONE: Record<VehicleStatus, StatusTone> = {
  unknown: "idle",
  offline: "error",
  parked: "warn",
  paused: "idle",
  moving: "ok",
  idle: "idle",
};

export interface FleetState {
  /** Time stands still in what is on screen: the live run, or the replay. */
  paused: boolean;
  /** Vehicles held by a park condition. */
  parked: ReadonlySet<string>;
}

type Subject = {
  id: string;
  speed: number;
  standing?: StandingReason;
  faults?: DeviceFaultInfo;
};

export function vehicleStatus(
  { id, speed, standing, faults }: Subject,
  { paused, parked }: FleetState,
  stale: boolean
): VehicleStatus {
  if (stale) return "unknown";
  if (isSilentDevice(faults)) return "offline";
  if (parked.has(id)) return "parked";
  // Before the first start nothing has a speed, and nothing is idle either.
  if (paused) return "paused";
  // One that creeps up in a queue has a speed, and stands all the same.
  return speed > 0 && !standing ? "moving" : "idle";
}

/**
 * A parked vehicle's last sample can still carry the speed it came in with, and
 * how fast an offline one goes, nobody knows.
 */
export function shownSpeed(speed: number, status: VehicleStatus): number | null {
  if (status === "offline") return null;
  return status === "parked" ? 0 : Math.round(speed);
}

/**
 * The faults worth a badge. A park condition jitters the position itself, as a
 * parked tracker does, and the simulator reports that as drift: not a fault.
 */
export function shownFaults(
  faults: DeviceFaultInfo | undefined,
  status: VehicleStatus
): DeviceFaultInfo | undefined {
  if (status !== "parked" || !faults?.active.includes("gps_drift")) return faults;
  return { ...faults, active: faults.active.filter((kind) => kind !== "gps_drift") };
}

// ─── Shared state ───────────────────────────────────────────────────
// A module store, like `staleData`: it changes when somebody presses pause or
// parks a vehicle, never with a position, so reading it costs a row nothing.

const NONE: ReadonlySet<string> = new Set();
const RUNNING: FleetState = { paused: false, parked: NONE };

let state = RUNNING;
const listeners = new Set<() => void>();

export function setFleetState(next: FleetState): void {
  if (next.paused === state.paused && next.parked === state.parked) return;
  state = next;
  for (const listener of listeners) listener();
}

/** Back to a running simulation with nothing parked. For tests. */
export const resetFleetState = () => setFleetState(RUNNING);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tells one vehicle's status. The function changes only when the answers may. */
export function useVehicleStatus(): (vehicle: Subject) => VehicleStatus {
  const fleet = useSyncExternalStore(
    subscribe,
    () => state,
    () => RUNNING
  );
  const stale = useStaleSince() !== null;
  return useCallback((vehicle) => vehicleStatus(vehicle, fleet, stale), [fleet, stale]);
}

/** Feeds the store. Mounted once, by App. */
export function useTrackFleetState(
  running: boolean,
  replay: ReplayStatus,
  marks: ReadonlyMap<string, VehicleMark>
): void {
  const replaying = replay.mode === "replay";
  const paused = replaying ? replay.paused === true : !running;
  const parked = useMemo(() => {
    // Conditions hold the live run's vehicles, not those of a recording.
    if (replaying) return NONE;
    const ids = [...marks].filter(([, mark]) => mark === MARK_PARKED).map(([id]) => id);
    return ids.length > 0 ? new Set(ids) : NONE;
  }, [marks, replaying]);
  useEffect(() => setFleetState({ paused, parked }), [paused, parked]);
}
