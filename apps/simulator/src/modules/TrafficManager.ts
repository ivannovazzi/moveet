import type { SimulationClock } from "./SimulationClock";
import {
  getDemandMultiplier,
  DEFAULT_TRAFFIC_PROFILE,
  type TrafficProfile,
} from "../utils/trafficProfiles";
import type { Edge, HighwayType } from "../types";

/**
 * Share of a road's capacity the traffic outside the simulation takes at demand
 * 1, and the most it can take.
 */
const BACKGROUND_LOAD = 0.4;
const MAX_BACKGROUND_LOAD = 2;

export class TrafficManager {
  private edgeOccupancy: Map<string, number> = new Map();
  private static readonly CAPACITY_PER_KM = 20;
  private profile: TrafficProfile = { ...DEFAULT_TRAFFIC_PROFILE };
  private readonly background = new Map<HighwayType, number>();
  private backgroundHour = -1;
  private backgroundChanges = 0;

  constructor(private clock?: SimulationClock) {}

  enter(edgeId: string): void {
    this.edgeOccupancy.set(edgeId, (this.edgeOccupancy.get(edgeId) ?? 0) + 1);
  }

  leave(edgeId: string): void {
    const count = (this.edgeOccupancy.get(edgeId) ?? 1) - 1;
    if (count <= 0) this.edgeOccupancy.delete(edgeId);
    else this.edgeOccupancy.set(edgeId, count);
  }

  /**
   * Returns a speed multiplier (0.2 to 1.0) based on edge congestion and time-of-day demand.
   */
  getCongestionFactor(
    edgeId: string,
    edgeDistanceKm: number,
    highway: HighwayType = "primary"
  ): number {
    const count = this.edgeOccupancy.get(edgeId) ?? 0;
    const capacity = Math.max(1, edgeDistanceKm * TrafficManager.CAPACITY_PER_KM);
    const hour = this.clock?.getHour() ?? new Date().getHours();
    const demand = getDemandMultiplier(this.profile, hour, highway);
    const effectiveOccupancy = count * demand;
    const occupancyRatio = effectiveOccupancy / capacity;
    return Math.max(0.2, 1 / (1 + occupancyRatio * occupancyRatio));
  }

  /**
   * Speed multiplier for a road from its class and the time of day alone: the
   * traffic that is not simulated. The realistic traffic model uses it instead
   * of {@link getCongestionFactor}, because there the simulated vehicles slow
   * each other down by queueing and following, and counting them here as well
   * would charge the same delay twice.
   *
   * The BPR curve 1 / (1 + 0.15 (v/c)^4), so demand 2.5 (evening rush) costs 13%.
   */
  getBackgroundFactor(highway: HighwayType): number {
    const hour = this.clock?.getHour() ?? new Date().getHours();
    if (hour !== this.backgroundHour) {
      this.backgroundHour = hour;
      this.forgetBackground();
    }
    let factor = this.background.get(highway);
    if (factor === undefined) {
      const load = Math.min(
        MAX_BACKGROUND_LOAD,
        BACKGROUND_LOAD * getDemandMultiplier(this.profile, hour, highway)
      );
      factor = 1 / (1 + 0.15 * load ** 4);
      this.background.set(highway, factor);
    }
    return factor;
  }

  /** Changes whenever {@link getBackgroundFactor} may answer differently. */
  get backgroundVersion(): number {
    const hour = this.clock?.getHour() ?? new Date().getHours();
    if (hour !== this.backgroundHour) {
      this.backgroundHour = hour;
      this.forgetBackground();
    }
    return this.backgroundChanges;
  }

  private forgetBackground(): void {
    this.background.clear();
    this.backgroundChanges++;
  }

  /** Forgets every edge's occupancy (the roster it counted is gone). The profile survives. */
  clear(): void {
    this.edgeOccupancy.clear();
  }

  getProfile(): TrafficProfile {
    return { ...this.profile, timeRanges: [...this.profile.timeRanges] };
  }

  setProfile(profile: TrafficProfile): void {
    this.profile = profile;
    this.forgetBackground();
  }

  /**
   * Returns a snapshot of all edges with congestion data.
   * congestionFactor: 1.0 = free flow, 0.2 = completely jammed.
   */
  getTrafficSnapshot(getEdge: (id: string) => Edge | undefined): Array<{
    edgeId: string;
    congestion: number;
    coordinates: [number, number][];
    highway: string;
    streetId: string;
  }> {
    const result: Array<{
      edgeId: string;
      congestion: number;
      coordinates: [number, number][];
      highway: string;
      streetId: string;
    }> = [];
    for (const [edgeId, count] of this.edgeOccupancy) {
      if (count <= 0) continue;
      const edge = getEdge(edgeId);
      if (!edge) continue;
      const congestion = this.getCongestionFactor(edgeId, edge.distance, edge.highway);
      result.push({
        edgeId,
        congestion,
        coordinates: [
          [edge.start.coordinates[1], edge.start.coordinates[0]],
          [edge.end.coordinates[1], edge.end.coordinates[0]],
        ],
        highway: edge.highway,
        streetId: edge.streetId,
      });
    }
    return result;
  }
}
