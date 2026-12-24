import type { Vehicle, VehicleStats, AnalyticsSummary, FleetAnalytics } from "../types";
import type { VehicleRegistry } from "./VehicleRegistry";
import type { FleetManager } from "./FleetManager";
import { Odometer } from "./Odometer";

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
    if (distanceDelta > 0 || (this.isDriving(vehicle) && vehicle.dwellUntil === undefined)) {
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
   * Records the optimal (shortest-path) distance for efficiency tracking.
   */
  onDirectionSet(vehicleId: string, routeDistance: number): void {
    const stats = this.getOrCreateStats(vehicleId);
    stats.optimalDistance = routeDistance;
    // Reset actual distance for the new route segment
    stats.actualDistance = 0;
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
    let efficiencySum = 0;
    let efficiencyCount = 0;
    let activeCount = 0;

    for (const vid of vehicleIds) {
      const vs = this.stats.get(vid);
      if (!vs) continue;
      vehicleStatsList.push(vs);
      totalDistance += vs.distanceTraveled;
      totalIdleTime += vs.idleTime;
      if (vs.avgSpeed > 0) {
        speedSum += vs.avgSpeed;
        speedCount += 1;
      }
      if (vs.optimalDistance > 0 && vs.actualDistance > 0) {
        // Cap at 1.0: a vehicle mid-route has actual << optimal, which would
        // otherwise explode the ratio. 1.0 = perfect (on-path so far).
        efficiencySum += Math.min(vs.optimalDistance / vs.actualDistance, 1);
        efficiencyCount += 1;
      }

      // Consider vehicle active if it had recent activity
      const vehicle = this.registry.get(vid);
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
      totalIdleTime,
      routeEfficiency: efficiencyCount > 0 ? efficiencySum / efficiencyCount : 1,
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
    let efficiencySum = 0;
    let efficiencyCount = 0;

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
      if (vs.optimalDistance > 0 && vs.actualDistance > 0) {
        // Cap at 1.0: a vehicle mid-route has actual << optimal, which would
        // otherwise explode the ratio. 1.0 = perfect (on-path so far).
        efficiencySum += Math.min(vs.optimalDistance / vs.actualDistance, 1);
        efficiencyCount += 1;
      }
    }

    return {
      totalVehicles,
      activeVehicles,
      totalDistanceTraveled,
      avgSpeed: speedCount > 0 ? speedSum / speedCount : 0,
      totalIdleTime,
      avgRouteEfficiency: efficiencyCount > 0 ? efficiencySum / efficiencyCount : 1,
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
