import { EventEmitter } from "events";
import type { DirectionResult, JobStopRequest, VehicleDTO, Waypoint } from "@moveet/shared-types";
import type { JobVehicleGateway } from "../../modules/JobManager";

/** Vehicles that take the routes they are given and arrive when told to. */
export class FakeFleet extends EventEmitter implements JobVehicleGateway {
  capacities = new Map<string, number>();
  trips = new Map<string, { waypoints: Waypoint[]; next: number }>();
  /** Length of every leg of the routes it finds. */
  legKm = 1;
  /** Driving time of every leg of the routes it finds. */
  legSeconds = 90;
  calls: { vehicleId: string; labels: string[]; waypoints: Waypoint[] }[] = [];
  /** Decides the outcome of the next route searches; ok when it returns nothing. */
  answer: (
    vehicleId: string,
    waypoints: Waypoint[]
  ) => Partial<DirectionResult> | undefined | Promise<Partial<DirectionResult> | undefined> = () =>
    undefined;

  constructor(readonly roster: VehicleDTO[]) {
    super();
  }

  getTrueVehicles() {
    return this.roster;
  }

  capacityOf(id: string) {
    return this.capacities.get(id) ?? 4;
  }

  async estimateTo() {
    return null;
  }

  async findAndSetWaypointRoutes(vehicleId: string, waypoints: Waypoint[]) {
    const labels = waypoints.map((w) => w.label ?? "?");
    this.calls.push({ vehicleId, labels, waypoints });
    const outcome = await this.answer(vehicleId, waypoints);
    if (outcome) return { vehicleId, status: "error" as const, error: "No route", ...outcome };
    this.trips.set(vehicleId, { waypoints, next: 0 });
    this.emit("direction", { vehicleId, waypoints, reason: "waypoints" });
    const distance = this.legKm;
    const seconds = this.legSeconds;
    const legs = waypoints.map(() => ({ start: [0, 0], end: [0, 0], distance, seconds }));
    return {
      vehicleId,
      status: "ok" as const,
      legs,
      route: { distance: legs.length * distance },
    } as DirectionResult;
  }

  /** Reaches the next stop of the current trip. */
  arrive(vehicleId: string): void {
    const trip = this.trips.get(vehicleId)!;
    const waypointIndex = trip.next++;
    const remaining = trip.waypoints.length - waypointIndex - 1;
    this.emit("waypoint:reached", { vehicleId, waypointIndex, remaining });
    if (remaining === 0) {
      this.trips.delete(vehicleId);
      this.emit("route:completed", { vehicleId });
    }
  }
}

/** A point `km` along a road running east. */
export const at = (km: number): [number, number] => [0.0001, km / 111.2];
export const vehicle = (id: string, km: number): VehicleDTO => ({
  id,
  name: `Unit ${id}`,
  type: "car",
  position: at(km),
  speed: 0,
  heading: 0,
});
export const place = (km: number, more: Partial<JobStopRequest> = {}): JobStopRequest => ({
  lat: at(km)[0],
  lng: at(km)[1],
  ...more,
});
