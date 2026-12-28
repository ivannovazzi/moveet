/**
 * The roads as one worker searches them: the shared {@link RoadTables} and what
 * driving each edge costs right now, which is the worker's own.
 */

import { applyDynamicCost, clampLearnedSpeed } from "./cost";
import { HIGHWAY_CLASSES, type RoadTables } from "./roadTables";

/** Edges with an incident, and what it does to the speed on each (0 closes it). */
export interface RouteIncidents {
  edges: Int32Array;
  factors: Float64Array;
}

export class RoadGraph {
  /** Hours to drive each edge now, Infinity when it cannot be used. */
  readonly cost: Float64Array;
  /** Rises when weather or learned speeds change edge costs. Incidents do not count. */
  costVersion = 0;

  /** `roads.baseCost`, or the learned-speed cost while an edge is in the active table. */
  private readonly base: Float64Array;
  private overridden = new Int32Array(0);
  private weatherFactor = 1;
  /** Edges whose cost currently carries an incident, restored by the next call. */
  private incidentEdges: number[] = [];

  /** @param speedProfileRatio  See `clampLearnedSpeed`; null without learned speeds. */
  constructor(
    readonly roads: RoadTables,
    private readonly speedProfileRatio: number | null
  ) {
    this.base = speedProfileRatio === null ? roads.baseCost : roads.baseCost.slice();
    this.cost = new Float64Array(roads.edgeCount);
    for (let e = 0; e < roads.edgeCount; e++) this.cost[e] = this.costOf(e, undefined);
  }

  get nodeCount(): number {
    return this.roads.nodeCount;
  }

  get edgeCount(): number {
    return this.roads.edgeCount;
  }

  private costOf(edge: number, incidentFactor: number | undefined): number {
    const { passable, nodeDelay } = this.roads;
    if (passable[edge] === 0 || incidentFactor === 0) return Infinity;
    return applyDynamicCost(this.base[edge], incidentFactor, nodeDelay[edge], this.weatherFactor);
  }

  protected setCost(edge: number, cost: number): void {
    this.cost[edge] = cost;
  }

  private reprice(edge: number, incidentFactor?: number): void {
    this.setCost(edge, this.costOf(edge, incidentFactor));
  }

  /** Sets the global weather factor (already clamped) on every edge cost. */
  setWeatherFactor(factor: number): void {
    if (factor === this.weatherFactor) return;
    this.weatherFactor = factor;
    this.costVersion++;
    this.incidentEdges.length = 0;
    for (let e = 0; e < this.edgeCount; e++) this.reprice(e);
  }

  /**
   * Replaces the learned-speed table: listed edges are priced at their clamped
   * learned speed, edges of the previous table go back to their static cost.
   * A no-op when speed profiles are disabled for this graph.
   */
  setSpeedOverrides(table: { indices: ArrayLike<number>; speeds: ArrayLike<number> }): void {
    const ratio = this.speedProfileRatio;
    if (ratio === null) return;
    const { baseCost, edgeDistance, freeFlow } = this.roads;
    this.costVersion++;
    for (const e of this.overridden) {
      this.base[e] = baseCost[e];
      this.reprice(e);
    }
    const applied: number[] = [];
    for (let k = 0; k < table.indices.length; k++) {
      const e = table.indices[k];
      if (!(e >= 0 && e < this.edgeCount) || !(table.speeds[k] > 0)) continue;
      this.base[e] = edgeDistance[e] / clampLearnedSpeed(table.speeds[k], freeFlow[e], ratio);
      this.reprice(e);
      applied.push(e);
    }
    this.overridden = Int32Array.from(applied);
  }

  /** Prices `edge` with an incident factor until {@link clearIncidents}. */
  setIncident(edge: number, factor: number): void {
    this.reprice(edge, factor);
    this.incidentEdges.push(edge);
  }

  /** Restores every edge priced by {@link setIncident}. */
  clearIncidents(): void {
    for (const e of this.incidentEdges) this.reprice(e);
    this.incidentEdges.length = 0;
  }

  /** Bit mask of the restricted classes; unknown names restrict nothing. */
  highwayMask(restricted: readonly string[] | undefined): number {
    let mask = 0;
    for (const name of restricted ?? []) {
      const cls = HIGHWAY_CLASSES.indexOf(name);
      if (cls >= 0) mask |= 1 << cls;
    }
    return mask;
  }
}
