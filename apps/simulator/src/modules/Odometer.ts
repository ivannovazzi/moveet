import type { Edge, Vehicle } from "../types";
import { calculateDistance } from "../utils/helpers";

/** No vehicle drives this fast; a longer step is a relocation, not a trip. */
const MAX_PLAUSIBLE_KMH = 250;

interface Place {
  edge: Edge;
  progress: number;
}

/**
 * Measures how far vehicles really drove, from their true places along the road
 * at the end of each step.
 *
 * Not from the reported speed: a vehicle held at a stop keeps reporting one, and
 * covers no distance.
 */
export class Odometer {
  private readonly places = new Map<string, Place>();

  /**
   * Kilometres driven since the last reading, `stepMs` ago. Null when that is
   * not known: on the first reading, and when the vehicle was put somewhere else.
   */
  read(vehicle: Vehicle, stepMs: number): number | null {
    const { currentEdge: edge, progress } = vehicle;
    const place = this.places.get(vehicle.id);
    if (!place) {
      this.places.set(vehicle.id, { edge, progress });
      return null;
    }
    const km = drivenKm(place, edge, progress);
    place.edge = edge;
    place.progress = progress;
    return averageKmh(km, stepMs / 1000) > MAX_PLAUSIBLE_KMH ? null : km;
  }

  forget(vehicleId: string): void {
    this.places.delete(vehicleId);
  }

  reset(): void {
    this.places.clear();
  }
}

export function averageKmh(km: number, seconds: number): number {
  return seconds > 0 ? (km / seconds) * 3600 : 0;
}

/** Distance along the road between two places a vehicle was at one step apart. */
function drivenKm(from: Place, edge: Edge, progress: number): number {
  if (from.edge === edge) return Math.max(0, progress - from.progress) * edge.distance;
  const onward = progress * edge.distance;
  // It stood at a junction and left by another road than the one it was on.
  if (from.progress === 0 && from.edge.start.id === edge.start.id) return onward;
  const rest = (1 - from.progress) * from.edge.distance;
  // Usually 0: the edges join. Short ones can be driven whole in between.
  const between = calculateDistance(from.edge.end.coordinates, edge.start.coordinates);
  return rest + between + onward;
}
