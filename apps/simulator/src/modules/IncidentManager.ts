import { EventEmitter } from "events";
import { randomUUID } from "crypto";
import type { IncidentClearedPayload } from "@moveet/shared-types";
import type { Incident, IncidentDTO, IncidentType } from "../types";
import type { SimulationClock } from "./SimulationClock";
import { wallTimers, type TimerHandle, type Timers } from "../utils/timers";

export interface IncidentManagerOptions {
  /** Time and scheduling; pass the simulation's so incidents expire in simulated time. */
  timers?: Timers;
  /** Generates incident ids. Default: random UUIDs. */
  newId?: () => string;
}

export class IncidentManager extends EventEmitter {
  private incidents: Map<string, Incident> = new Map();
  private edgeIndex: Map<string, Set<string>> = new Map();
  private cleanupTimer: TimerHandle | null = null;
  private readonly timers: Timers;
  private readonly newId: () => string;

  /**
   * Incidents start and expire on `options.timers` when given. A `clock` alone
   * supplies the timestamps but not the cleanup schedule. With neither,
   * everything is wall time.
   */
  constructor(
    private readonly clock?: SimulationClock,
    options: IncidentManagerOptions = {}
  ) {
    super();
    const { timers } = options;
    this.timers = timers ?? wallTimers;
    if (timers) this.clock = undefined;
    this.newId = options.newId ?? randomUUID;
  }

  /** Current time in epoch ms, on the clock incidents are measured on. */
  private now(): number {
    return this.clock ? this.clock.timeline() : this.timers.now();
  }

  /**
   * Creates a new incident affecting the given edges.
   *
   * @param edgeIds - Edge IDs affected by this incident
   * @param type - Type of incident: 'accident', 'closure', or 'construction'
   * @param duration - Duration in milliseconds, or null to last until removed
   * @param severity - Severity from 0 to 1 (default: 0.5); the higher, the slower the road
   * @returns The created Incident object
   */
  createIncident(
    edgeIds: string[],
    type: IncidentType,
    duration: number | null,
    severity: number = 0.5,
    position?: [number, number]
  ): Incident {
    const speedFactor = this.computeSpeedFactor(type, severity);

    const incident: Incident = {
      id: this.newId(),
      edgeIds,
      type,
      severity,
      speedFactor,
      startTime: this.now(),
      duration,
      autoClears: duration !== null,
      position: position ?? [0, 0],
    };

    this.incidents.set(incident.id, incident);

    for (const edgeId of edgeIds) {
      let ids = this.edgeIndex.get(edgeId);
      if (!ids) {
        ids = new Set();
        this.edgeIndex.set(edgeId, ids);
      }
      ids.add(incident.id);
    }

    this.emit("incident:created", this.toDTO(incident));
    return incident;
  }

  /**
   * Removes an incident by ID.
   *
   * @param id - The incident ID to remove
   * @returns true if the incident existed and was removed, false otherwise
   */
  removeIncident(id: string): boolean {
    const incident = this.incidents.get(id);
    if (!incident) return false;

    this.removeFromIndex(incident);
    this.incidents.delete(id);
    this.announceCleared(incident, "manual");
    return true;
  }

  /**
   * Returns all active incidents.
   */
  getActiveIncidents(): Incident[] {
    return Array.from(this.incidents.values());
  }

  /**
   * Returns all incidents affecting a specific edge.
   *
   * @param edgeId - The edge ID to look up
   * @returns Array of incidents on this edge
   */
  getEdgeIncidents(edgeId: string): Incident[] {
    const ids = this.edgeIndex.get(edgeId);
    if (!ids || ids.size === 0) return [];

    const result: Incident[] = [];
    for (const id of ids) {
      const incident = this.incidents.get(id);
      if (incident) result.push(incident);
    }
    return result;
  }

  /**
   * Returns the lowest speedFactor for an edge (worst incident wins).
   * Returns 1.0 if no incidents affect this edge.
   *
   * @param edgeId - The edge ID to check
   */
  getEdgeSpeedFactor(edgeId: string): number {
    const ids = this.edgeIndex.get(edgeId);
    if (!ids || ids.size === 0) return 1.0;

    let min = 1.0;
    for (const id of ids) {
      const incident = this.incidents.get(id);
      if (incident && incident.speedFactor < min) {
        min = incident.speedFactor;
      }
    }
    return min;
  }

  /**
   * Returns true if any incident on this edge has speedFactor === 0 (fully blocked).
   *
   * @param edgeId - The edge ID to check
   */
  isEdgeBlocked(edgeId: string): boolean {
    const ids = this.edgeIndex.get(edgeId);
    if (!ids || ids.size === 0) return false;

    for (const id of ids) {
      const incident = this.incidents.get(id);
      if (incident && incident.speedFactor === 0) return true;
    }
    return false;
  }

  /**
   * Removes all active incidents, emitting 'incident:cleared' for each.
   */
  clearAll(): void {
    const cleared = [...this.incidents.values()];
    // Emptied first: listeners rebuild the slowed-down roads from what is left.
    this.incidents.clear();
    this.edgeIndex.clear();
    for (const incident of cleared) this.announceCleared(incident, "manual");
  }

  private announceCleared(incident: Incident, reason: "manual" | "expired"): void {
    const { id, type, position } = incident;
    const payload: IncidentClearedPayload = { id, reason, type, position };
    this.emit("incident:cleared", payload);
  }

  /**
   * Starts the periodic cleanup interval that auto-clears expired incidents.
   *
   * @param intervalMs - Cleanup check interval in milliseconds (default: 5000)
   */
  startCleanup(intervalMs: number = 5000): void {
    this.stopCleanup();
    this.cleanupTimer = this.timers.setInterval(() => this.cleanupExpired(), intervalMs);
  }

  /**
   * Stops the periodic cleanup interval.
   */
  stopCleanup(): void {
    if (this.cleanupTimer) {
      this.timers.clear(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * Converts an Incident to its DTO representation for API responses.
   *
   * @param incident - The incident to convert
   * @returns The IncidentDTO with computed expiresAt field
   */
  toDTO(incident: Incident): IncidentDTO {
    return {
      id: incident.id,
      edgeIds: incident.edgeIds,
      type: incident.type,
      severity: incident.severity,
      speedFactor: incident.speedFactor,
      startTime: incident.startTime,
      duration: incident.duration,
      expiresAt: incident.duration === null ? null : incident.startTime + incident.duration,
      autoClears: incident.autoClears,
      position: incident.position,
    };
  }

  /**
   * Replaces all incident state from a previously-saved snapshot.
   * Used by PersistenceManager during restore.
   *
   * @param incidents - Array of IncidentDTO-like objects
   */
  restoreIncidents(incidents: Array<Record<string, unknown>>): void {
    this.incidents.clear();
    this.edgeIndex.clear();
    const now = this.now();

    for (const raw of incidents) {
      const incident: Incident = {
        id: raw.id as string,
        edgeIds: raw.edgeIds as string[],
        type: raw.type as IncidentType,
        severity: raw.severity as number,
        speedFactor: raw.speedFactor as number,
        // Simulated time runs ahead of real time above 1x and starts over from
        // real time in a new process, so a saved start can lie in the future.
        startTime: Math.min(raw.startTime as number, now),
        duration: (raw.duration as number | null) ?? null,
        autoClears: raw.duration == null ? false : (raw.autoClears as boolean),
        position: raw.position as [number, number],
      };

      this.incidents.set(incident.id, incident);

      for (const edgeId of incident.edgeIds) {
        let ids = this.edgeIndex.get(edgeId);
        if (!ids) {
          ids = new Set();
          this.edgeIndex.set(edgeId, ids);
        }
        ids.add(incident.id);
      }
    }
  }

  /**
   * What is left of the speed on the road: the more severe, the less.
   */
  private computeSpeedFactor(type: IncidentType, severity: number): number {
    switch (type) {
      case "closure":
        return 0;
      case "accident":
        return 0.3 - severity * 0.2;
      case "construction":
        return 0.6 - severity * 0.3;
    }
  }

  /**
   * Removes an incident from the edge index.
   */
  private removeFromIndex(incident: Incident): void {
    for (const edgeId of incident.edgeIds) {
      const ids = this.edgeIndex.get(edgeId);
      if (ids) {
        ids.delete(incident.id);
        if (ids.size === 0) {
          this.edgeIndex.delete(edgeId);
        }
      }
    }
  }

  /**
   * Cleans up expired incidents that have autoClears enabled.
   */
  private cleanupExpired(): void {
    const now = this.now();
    for (const [id, incident] of this.incidents) {
      if (incident.duration === null || !incident.autoClears) continue;
      if (now >= incident.startTime + incident.duration) {
        this.removeFromIndex(incident);
        this.incidents.delete(id);
        this.announceCleared(incident, "expired");
      }
    }
  }
}
