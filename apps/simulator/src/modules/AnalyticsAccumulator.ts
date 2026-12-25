import type { Vehicle, VehicleStats, AnalyticsSummary, FleetAnalytics } from "../types";
import type { VehicleRegistry } from "./VehicleRegistry";
import type { FleetManager } from "./FleetManager";
import { Odometer } from "./Odometer";

/** A trip under way: from being sent off to arriving, however often it is rerouted. */
interface Trip {
  /** Seconds the way first planned would take on empty roads. */
  freeFlow: number;
  /** Seconds under way so far, held up by traffic or not. */
  taken: number;
  arrived: boolean;
}

/** What the trips a vehicle finished add up to, seconds. */
type FinishedTrips = Pick<Trip, "freeFlow" | "taken">;

/**
 * Incrementally accumulates per-vehicle analytics stats each game loop tick.
 *
 * Called after updateVehicle in gameLoopTick to track distance traveled,
 * idle/active time, average speed, waypoints reached, and route efficiency.
 */
export class AnalyticsAccumulator {
  private stats: Map<string, VehicleStats> = new Map();

  /** Distance each vehicle really drove, whatever speed it reports. */
  private readonly odometer = new Odometer();

  private readonly trips = new Map<string, Trip>();
  private readonly finished = new Map<string, FinishedTrips>();

  /** Running sum of speed samples per vehicle, for rolling average. */
  private speedSamples: Map<string, { sum: number; count: number }> = new Map();

  constructor(
    private registry: VehicleRegistry,
    private fleetManager: FleetManager,
    /** Whether a vehicle is on its way, which one standing in a queue is too. */
    private readonly isDriving: (vehicle: Vehicle) => boolean = (vehicle) => vehicle.speed > 0,
    /** What the statistics are stamped with. The server passes the simulated timeline. */
    private readonly now: () => number = Date.now
  ) {}

  // ─── Per-tick update ─────────────────────────────────────────────

  /**
   * Called once per tick per vehicle, after updateVehicle has run.
   * Accumulates distance, idle/active time, and speed stats.
   */
  updateVehicleStats(vehicle: Vehicle, deltaMs: number): void {
    const stats = this.getOrCreateStats(vehicle.id);
    const deltaSec = deltaMs / 1000;

    const distanceDelta = this.odometer.read(vehicle, deltaMs) ?? 0; // km
    stats.distanceTraveled += distanceDelta;
    stats.actualDistance += distanceDelta;

    // A vehicle held at a stop keeps its last speed, so that alone does not
    // make it a moving one. In the step it arrives in, it did move.
    const isUnderWay =
      distanceDelta > 0 || (this.isDriving(vehicle) && vehicle.dwellUntil === undefined);
    this.followTrip(vehicle.id, isUnderWay ? deltaSec : 0);
    if (isUnderWay) {
      stats.activeTime += deltaSec;

      // Update rolling average speed
      const samples = this.getOrCreateSpeedSamples(vehicle.id);
      samples.sum += vehicle.speed;
      samples.count += 1;
      stats.avgSpeed = samples.sum / samples.count;
    } else {
      // Vehicle is idle (standing without being held up by traffic, or dwelling at waypoint)
      stats.idleTime += deltaSec;
    }

    stats.lastUpdated = this.now();
  }

  // ─── Event handlers ──────────────────────────────────────────────

  /**
   * Called when a waypoint is reached.
   */
  onWaypointReached(vehicleId: string): void {
    const stats = this.getOrCreateStats(vehicleId);
    stats.waypointsReached += 1;
  }

  /**
   * Called when a direction/route is set for a vehicle.
   * Records the optimal (shortest-path) distance, and what the trip would take on
   * empty roads for efficiency tracking.
   *
   * `freeFlowSeconds`: from where the vehicle is to the destination.
   * `sameTrip`: a new way to the same destination, so what the trip was planned
   * as stands and the detour counts against it.
   */
  onDirectionSet(
    vehicleId: string,
    routeDistance: number,
    { freeFlowSeconds, sameTrip = false }: { freeFlowSeconds: number; sameTrip?: boolean }
  ): void {
    const stats = this.getOrCreateStats(vehicleId);
    stats.optimalDistance = routeDistance;
    // Reset actual distance for the new route segment
    stats.actualDistance = 0;
    if (sameTrip && this.trips.has(vehicleId)) return;
    this.trips.set(vehicleId, { freeFlow: freeFlowSeconds, taken: 0, arrived: false });
  }

  /**
   * Called when a vehicle arrives, in the middle of the step it arrives in: that
   * step still belongs to the trip.
   */
  onTripFinished(vehicleId: string): void {
    const trip = this.trips.get(vehicleId);
    if (trip) trip.arrived = true;
  }

  private followTrip(vehicleId: string, seconds: number): void {
    const trip = this.trips.get(vehicleId);
    if (!trip) return;
    trip.taken += seconds;
    if (!trip.arrived) return;
    this.trips.delete(vehicleId);
    const total = this.finished.get(vehicleId) ?? { freeFlow: 0, taken: 0 };
    total.freeFlow += trip.freeFlow;
    total.taken += trip.taken;
    this.finished.set(vehicleId, total);
  }

  /**
   * What the finished trips would have taken on empty roads against what they
   * took. Not the distances: vehicles drive the way they are given, so those only
   * differ after a reroute. Null before the first arrival: a trip under way has
   * not taken all its time yet, so it says nothing. At most 1, for a vehicle can
   * gain a little on the free-flow speed.
   */
  private efficiencyOf(vehicleIds: Iterable<string>): number | null {
    let freeFlow = 0;
    let taken = 0;
    for (const id of vehicleIds) {
      const trips = this.finished.get(id);
      if (!trips) continue;
      freeFlow += trips.freeFlow;
      taken += trips.taken;
    }
    return taken > 0 ? Math.min(freeFlow / taken, 1) : null;
  }

  /** Mean speed right now of the vehicles on their way; 0 when none is. */
  private currentSpeedOf(vehicles: Iterable<Vehicle>): number {
    let sum = 0;
    let count = 0;
    for (const vehicle of vehicles) {
      if (vehicle.dwellUntil !== undefined || !this.isDriving(vehicle)) continue;
      sum += vehicle.speed;
      count += 1;
    }
    return count > 0 ? sum / count : 0;
  }

  // ─── Query methods ───────────────────────────────────────────────

  getStats(vehicleId: string): VehicleStats | undefined {
    return this.stats.get(vehicleId);
  }

  getAllStats(): Map<string, VehicleStats> {
    return this.stats;
  }

  /**
   * Computes the fleet-level summary for a specific fleet.
   */
  getFleetStats(fleetId: string): FleetAnalytics {
    const fleet = this.fleetManager.getFleets().find((f) => f.id === fleetId);
    const vehicleIds = fleet?.vehicleIds ?? [];

    const vehicleStatsList: VehicleStats[] = [];
    let totalDistance = 0;
    let totalIdleTime = 0;
    let speedSum = 0;
    let speedCount = 0;
    let activeCount = 0;
    const vehicles: Vehicle[] = [];

    for (const vid of vehicleIds) {
      const vehicle = this.registry.get(vid);
      if (vehicle) vehicles.push(vehicle);
      const vs = this.stats.get(vid);
      if (!vs) continue;
      vehicleStatsList.push(vs);
      totalDistance += vs.distanceTraveled;
      totalIdleTime += vs.idleTime;
      if (vs.avgSpeed > 0) {
        speedSum += vs.avgSpeed;
        speedCount += 1;
      }

      // Consider vehicle active if it had recent activity
      if (vehicle && this.isDriving(vehicle)) {
        activeCount += 1;
      }
    }

    return {
      fleetId,
      vehicleCount: vehicleIds.length,
      activeCount,
      totalDistance,
      avgSpeed: speedCount > 0 ? speedSum / speedCount : 0,
      currentSpeed: this.currentSpeedOf(vehicles),
      totalIdleTime,
      routeEfficiency: this.efficiencyOf(vehicleIds),
      vehicles: vehicleStatsList,
    };
  }

  /**
   * Computes the global analytics summary across all vehicles.
   */
  getSummary(): AnalyticsSummary {
    const allVehicles = this.registry.getAll();
    const totalVehicles = allVehicles.size;
    let activeVehicles = 0;
    let totalDistanceTraveled = 0;
    let totalIdleTime = 0;
    let speedSum = 0;
    let speedCount = 0;

    for (const [vid, vehicle] of allVehicles) {
      if (this.isDriving(vehicle)) {
        activeVehicles += 1;
      }

      const vs = this.stats.get(vid);
      if (!vs) continue;
      totalDistanceTraveled += vs.distanceTraveled;
      totalIdleTime += vs.idleTime;
      if (vs.avgSpeed > 0) {
        speedSum += vs.avgSpeed;
        speedCount += 1;
      }
    }

    return {
      totalVehicles,
      activeVehicles,
      totalDistanceTraveled,
      avgSpeed: speedCount > 0 ? speedSum / speedCount : 0,
      currentSpeed: this.currentSpeedOf(allVehicles.values()),
      totalIdleTime,
      avgRouteEfficiency: this.efficiencyOf(allVehicles.keys()),
      timestamp: this.now(),
    };
  }

  /**
   * Builds a full analytics snapshot (summary + per-fleet breakdowns).
   *
   * Prunes stats for retired vehicle ids first. Per-id maps grow as vehicles
   * appear but are otherwise cleared only on full reset, so without this a long
   * run with id churn (e.g. adapter-sourced vehicles whose ids come and go)
   * leaks one entry per retired id. The prune runs here, on the periodic
   * snapshot path, not on the hot per-tick path.
   */
  getSnapshot(): { summary: AnalyticsSummary; fleets: FleetAnalytics[] } {
    this.pruneRetired();
    const summary = this.getSummary();
    const fleets = this.fleetManager.getFleets().map((f) => this.getFleetStats(f.id));

    return { summary, fleets };
  }

  // ─── Lifecycle ───────────────────────────────────────────────────

  /**
   * Drops all accumulated state for a single vehicle. Call when a vehicle is
   * removed from the registry so its analytics do not outlive it.
   */
  removeVehicle(vehicleId: string): void {
    this.stats.delete(vehicleId);
    this.odometer.forget(vehicleId);
    this.speedSamples.delete(vehicleId);
    this.trips.delete(vehicleId);
    this.finished.delete(vehicleId);
  }

  /**
   * Removes per-id state for any vehicle no longer present in the registry.
   * Bounded by the number of currently-tracked ids and runs off the hot path.
   */
  private pruneRetired(): void {
    for (const id of this.stats.keys()) {
      if (!this.registry.has(id)) this.removeVehicle(id);
    }
    // odometer / speedSamples ids are always a subset of stats ids (every
    // accumulate path calls getOrCreateStats), but sweep the samples defensively
    // in case state was set without a corresponding stats entry.
    for (const id of this.speedSamples.keys()) {
      if (!this.registry.has(id)) this.speedSamples.delete(id);
    }
  }

  // ─── Reset ───────────────────────────────────────────────────────

  resetStats(): void {
    this.stats.clear();
    this.odometer.reset();
    this.speedSamples.clear();
    this.trips.clear();
    this.finished.clear();
  }

  // ─── Helpers ─────────────────────────────────────────────────────

  private getOrCreateStats(vehicleId: string): VehicleStats {
    let s = this.stats.get(vehicleId);
    if (!s) {
      s = {
        distanceTraveled: 0,
        idleTime: 0,
        activeTime: 0,
        avgSpeed: 0,
        optimalDistance: 0,
        actualDistance: 0,
        waypointsReached: 0,
        lastUpdated: this.now(),
      };
      this.stats.set(vehicleId, s);
    }
    return s;
  }

  private getOrCreateSpeedSamples(vehicleId: string): {
    sum: number;
    count: number;
  } {
    let s = this.speedSamples.get(vehicleId);
    if (!s) {
      s = { sum: 0, count: 0 };
      this.speedSamples.set(vehicleId, s);
    }
    return s;
  }
}
