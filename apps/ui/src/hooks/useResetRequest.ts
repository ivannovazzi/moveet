import { useCallback, useEffect, useRef } from "react";
import { onWorldChange } from "@/data/worldChange";
import { resetSimulation } from "@/lib/transport";
import type { ModeGuard } from "./useModeGuard";

export interface RunState {
  running: boolean;
  /** Kilometres driven since the simulator last reset. */
  distance: number;
  /** Jobs on the board. */
  jobs: number;
}

/**
 * Whether there is a run that throwing it away would lose, read at call time.
 * There is one when the simulation has been seen running since the last reset,
 * or when the fleet has covered ground (it ran before this page opened).
 */
function useHasRun(run: RunState): () => boolean {
  const hasRun = useRef(false);
  if (run.running) hasRun.current = true;

  const runRef = useRef(run);
  runRef.current = run;
  // Analytics keep the old distance until the next run reports, so what counts
  // is distance added since the last reset, not the figure itself.
  const distanceAtReset = useRef(0);

  useEffect(
    () =>
      onWorldChange((change) => {
        if (change !== "new-run") return;
        hasRun.current = false;
        distanceAtReset.current = runRef.current.distance;
      }),
    []
  );

  return useCallback(() => {
    const { distance } = runRef.current;
    return hasRun.current || (distance > 0 && distance !== distanceAtReset.current);
  }, []);
}

const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The one way to reset from the UI: asks first when there is a run to lose.
 *
 * Reset sits one key away from Pause and throws away the whole run, so a slip
 * cost everything since Start. Jobs count as a run too. A fresh simulation
 * still resets on the first press.
 */
export function useResetRequest(guard: ModeGuard, run: RunState): () => void {
  const hasRun = useHasRun(run);
  const { jobs } = run;
  const { request } = guard;
  return useCallback(() => {
    const reset = () => void resetSimulation();
    if (!hasRun() && jobs === 0) {
      request(reset);
      return;
    }
    const withJobs = jobs > 0 ? ` and its ${counted(jobs, "job")}` : "";
    request(reset, { loses: `this run${withJobs}`, label: "Reset" });
  }, [request, hasRun, jobs]);
}

/** What has been put on the map by hand, and goes with it. */
export interface PlacedOnMap {
  geofences: number;
  heatZones: number;
  incidents: number;
  startPoints: number;
  /** Conditions that park vehicles; the others are about devices and stay. */
  parking: number;
}

/**
 * The one way to switch maps from the UI. A switch resets the simulation and
 * drops everything placed on the old map, so it names what would go and asks;
 * with nothing to lose it switches at once.
 */
export function useMapSwitchRequest(
  guard: ModeGuard,
  run: RunState,
  placed: PlacedOnMap
): (activate: () => void) => void {
  const hasRun = useHasRun(run);
  const { jobs } = run;
  const { geofences, heatZones, incidents, startPoints, parking } = placed;
  const { request } = guard;
  return useCallback(
    (activate: () => void) => {
      const lost = [
        hasRun() && "this run",
        jobs > 0 && counted(jobs, "job"),
        geofences > 0 && counted(geofences, "geofence"),
        heatZones > 0 && counted(heatZones, "heat zone"),
        incidents > 0 && counted(incidents, "incident"),
        startPoints > 0 && counted(startPoints, "start point"),
        parking > 0 && counted(parking, "parking condition"),
      ].filter((item): item is string => Boolean(item));
      if (lost.length === 0) {
        request(activate);
        return;
      }
      const last = lost.pop() as string;
      const loses = lost.length > 0 ? `${lost.join(", ")} and ${last}` : last;
      request(activate, { loses, label: "Switch map" });
    },
    [request, hasRun, jobs, geofences, heatZones, incidents, startPoints, parking]
  );
}
