/**
 * Who draws the fleet right now: the sprites or the density plate.
 *
 * With the Density key set to on or off the answer is `shouldAggregate`. On Auto
 * the plate comes on by itself where the sprites pile up past reading, which is
 * also where they cost the most to draw (`nextAutoDensity`).
 *
 * The camera lives in the map and the rail lives outside it, so the decision is
 * kept in a small store: `VehiclesLayer` updates it from its frame loop, and
 * React only hears about it when it flips.
 */
import { useSyncExternalStore } from "react";
import type { Crowding } from "./crowding";
import {
  DENSITY_MIN_VEHICLES,
  DENSITY_ZOOM_THRESHOLD,
  nextAutoDensity,
  shouldAggregate,
} from "./densityView";

class DensityGate {
  private engaged = false;
  private covered = false;
  private tooClose = false;
  private replacing = false;
  private listeners = new Set<() => void>();

  /**
   * Whether the sprites should stand down this frame. `toggle` is the user's
   * choice, undefined for Auto; only Auto looks at the crowding.
   */
  update(
    toggle: boolean | undefined,
    zoom: number,
    vehicleCount: number,
    crowding: Crowding
  ): boolean {
    const tooClose =
      toggle === true && zoom >= DENSITY_ZOOM_THRESHOLD && vehicleCount >= DENSITY_MIN_VEHICLES;
    if (toggle !== undefined) {
      const replacing = shouldAggregate({ enabled: toggle, zoom, vehicleCount });
      this.set(false, tooClose, replacing);
      return replacing;
    }
    const engaged = nextAutoDensity(this.engaged, zoom, crowding);
    // The plate is a lazy chunk plus a first sample away. Until it is really
    // drawn the sprites stay, or the map would go blank for that long.
    this.set(engaged, tooClose, engaged && this.covered);
    return this.replacing;
  }

  /** The plate reports whether it is on screen. */
  setCovered(covered: boolean): void {
    this.covered = covered;
  }

  /** Nobody is deciding any more (the vehicles layer is gone). */
  reset(): void {
    this.set(false, false, false);
  }

  /** Whether the plate is on without having been asked for. */
  isEngaged = (): boolean => this.engaged;

  /** Whether the plate was asked for and would be drawn from further out. */
  isTooClose = (): boolean => this.tooClose;

  /** Whether the plate stands in for the vehicles, however it came on. */
  isReplacing = (): boolean => this.replacing;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(engaged: boolean, tooClose: boolean, replacing: boolean): void {
    if (engaged === this.engaged && tooClose === this.tooClose && replacing === this.replacing) {
      return;
    }
    this.engaged = engaged;
    this.tooClose = tooClose;
    this.replacing = replacing;
    for (const listener of this.listeners) listener();
  }
}

export const densityGate = new DensityGate();

/** Whether the density view is currently on by itself. */
export function useAutoDensity(): boolean {
  return useSyncExternalStore(densityGate.subscribe, densityGate.isEngaged);
}

/** Whether the density view is drawn in place of the vehicles. */
export function useDensityReplacing(): boolean {
  return useSyncExternalStore(densityGate.subscribe, densityGate.isReplacing);
}

/** Whether the density view is on but waits for the camera to go further out. */
export function useDensityTooClose(): boolean {
  return useSyncExternalStore(densityGate.subscribe, densityGate.isTooClose);
}
