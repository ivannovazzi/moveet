import type { Position } from "../types";
import type { DrivenPath, GeoFenceManager } from "./GeoFenceManager";
import type { SimulationStep, SimulationSystem } from "./SimulationEngine";
import type { VehicleManager } from "./VehicleManager";

interface Track {
  /** Where the step under way began and the junctions passed since. */
  points: Position[];
  /** Where it was last checked. */
  checked: Position | null;
}

/**
 * Follows every vehicle through every simulation step and has its way checked
 * against the geofences. Because it goes by steps, and not by a timer, a run
 * sees the same crossings whatever speed it runs at.
 *
 * A device with a fault profile is different: what is known about its vehicle is
 * what it reports, so those reports are checked instead, one position at a time.
 */
export class GeoFenceWatch implements SimulationSystem {
  readonly name = "geofences";
  private readonly tracks = new Map<string, Track>();
  /** The zones as they were when vehicles were last checked. */
  private revision = -1;

  constructor(
    private readonly vehicles: VehicleManager,
    private readonly fences: GeoFenceManager
  ) {
    vehicles.engine.addSystem(this);
    vehicles.onNodePassed = (id, position) => void this.tracks.get(id)?.points.push(position);
    vehicles.on("update", (report) => {
      // Only a device with a fault profile puts its own time on a report.
      if (report.timestamp !== undefined) this.fences.checkVehicles([report]);
    });
  }

  beforeVehicles(): void {
    if (!this.fences.isWatching) {
      this.tracks.clear();
      return;
    }
    const roster = this.vehicles.registry.getAll();
    if (this.tracks.size > roster.size) {
      for (const id of this.tracks.keys()) if (!roster.has(id)) this.tracks.delete(id);
    }
    for (const { id, position } of roster.values()) {
      const track = this.tracks.get(id);
      if (track) {
        track.points.length = 1;
        track.points[0] = position;
      } else this.tracks.set(id, { points: [position], checked: null });
    }
  }

  afterVehicles({ dtMs, now }: SimulationStep): void {
    if (this.tracks.size === 0) return;
    const { fences } = this;
    const zonesChanged = this.revision !== fences.revision;
    this.revision = fences.revision;

    const { faults, registry } = this.vehicles;
    const faulty = faults.isActive();
    const paths: DrivenPath[] = [];
    for (const { id, name, position } of registry.getAll().values()) {
      const track = this.tracks.get(id);
      if (!track) continue;
      const { points } = track;
      const stood = points.length === 1 && points[0] === position;
      if (faulty && faults.hasProfile(id, now)) {
        track.checked = null;
      } else if (!stood || zonesChanged || track.checked !== position) {
        track.checked = position;
        if (!stood) points.push(position);
        if (fences.concerns(id, points)) {
          paths.push({
            vehicleId: id,
            vehicleName: name,
            points: [...points],
            from: now - dtMs,
            to: now,
          });
        }
      }
    }
    if (paths.length > 0) fences.checkPaths(paths);
  }
}
