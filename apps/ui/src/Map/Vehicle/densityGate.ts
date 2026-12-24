/**
 * Who draws the fleet right now: the sprites or the density plate.
 *
 * With the Density key pressed the answer is `shouldAggregate`. Left alone, the
 * plate comes on by itself for fleets where a zoomed-out sprite field is both
 * unreadable and the most expensive thing on screen (`nextAutoDensity`), and
 * the key, once pressed either way, overrides that.
 *
 * The camera lives in the map and the rail lives outside it, so the decision is
 * kept in a small store: `VehiclesLayer` updates it from its frame loop, and
 * React only hears about it when it flips.
 */
import { useSyncExternalStore } from "react";
import { nextAutoDensity, shouldAggregate } from "./densityView";

class DensityGate {
  private engaged = false;
  private covered = false;
  private listeners = new Set<() => void>();

  /**
   * Whether the sprites should stand down this frame. `toggle` is the user's
   * choice, undefined while they have not made one.
   */
  update(toggle: boolean | undefined, zoom: number, vehicleCount: number): boolean {
    if (toggle !== undefined) {
      this.engage(false);
      return shouldAggregate({ enabled: toggle, zoom, vehicleCount });
    }
    this.engage(nextAutoDensity(this.engaged, zoom, vehicleCount));
    // The plate is a lazy chunk plus a first sample away. Until it is really
    // drawn the sprites stay, or the map would go blank for that long.
    return this.engaged && this.covered;
  }

  /** The plate reports whether it is on screen. */
  setCovered(covered: boolean): void {
    this.covered = covered;
  }

  /** Nobody is deciding any more (the vehicles layer is gone). */
  reset(): void {
    this.engage(false);
  }

  /** Whether the plate is on without having been asked for. */
  isEngaged = (): boolean => this.engaged;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private engage(engaged: boolean): void {
    if (engaged === this.engaged) return;
    this.engaged = engaged;
    for (const listener of this.listeners) listener();
  }
}

export const densityGate = new DensityGate();

/** Whether the density view is currently on by itself. */
export function useAutoDensity(): boolean {
  return useSyncExternalStore(densityGate.subscribe, densityGate.isEngaged);
}
