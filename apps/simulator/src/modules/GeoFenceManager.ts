import { EventEmitter } from "events";
import type { GeoFence, GeoFenceEvent } from "@moveet/shared-types";
import type { Position, VehicleDTO } from "../types";

/** Where a vehicle drove between two simulated times. */
export interface DrivenPath {
  vehicleId: string;
  vehicleName: string;
  /** The points it passed, in order; a single one when it stood still. */
  points: readonly Position[];
  /** Simulated epoch ms at the first point and at the last. */
  from: number;
  to: number;
}

/** The box around a polygon or a path, in degrees. */
interface Bounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

function zoneBounds({ polygon }: GeoFence): Bounds {
  const box = { minLat: Infinity, maxLat: -Infinity, minLng: Infinity, maxLng: -Infinity };
  for (const [lng, lat] of polygon) {
    if (lat < box.minLat) box.minLat = lat;
    if (lat > box.maxLat) box.maxLat = lat;
    if (lng < box.minLng) box.minLng = lng;
    if (lng > box.maxLng) box.maxLng = lng;
  }
  return box;
}

/** Whether a path stays wholly on one side of the box, so that it cannot touch it. */
function passesBy(points: readonly Position[], box: Bounds): boolean {
  let north = true;
  let south = true;
  let east = true;
  let west = true;
  for (let i = 0; i < points.length; i++) {
    const lat = points[i][0];
    const lng = points[i][1];
    if (lat <= box.maxLat) north = false;
    if (lat >= box.minLat) south = false;
    if (lng <= box.maxLng) east = false;
    if (lng >= box.minLng) west = false;
  }
  return north || south || east || west;
}

/** Two places on a path closer than this share of its length are one. */
const SAME_PLACE = 1e-9;

/**
 * Determines whether a point [lng, lat] is inside a polygon using the
 * standard ray-casting algorithm.
 *
 * @param point  [longitude, latitude]
 * @param polygon  Array of [longitude, latitude] coordinate pairs
 */
function pointInPolygon(point: [number, number], polygon: [number, number][]): boolean {
  const [px, py] = point;
  let inside = false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];

    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;

    if (intersects) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * Where a path changes sides of a polygon: from which share of its length on it
 * is inside or outside. The first entry is its start.
 */
function sidesAlong(
  points: readonly Position[],
  polygon: [number, number][]
): { at: number; inside: boolean }[] {
  const isInside = ([lat, lng]: Position) => pointInPolygon([lng, lat], polygon);
  const shrink = Math.cos((points[0][0] * Math.PI) / 180);
  const reached = [0];
  for (let i = 1; i < points.length; i++) {
    const dLat = points[i][0] - points[i - 1][0];
    const dLng = (points[i][1] - points[i - 1][1]) * shrink;
    reached.push(reached[i - 1] + Math.hypot(dLat, dLng));
  }
  const length = reached[reached.length - 1];
  if (length === 0) return [{ at: 0, inside: isInside(points[0]) }];

  const cuts = [0, 1];
  for (let i = 1; i < points.length; i++) {
    const [aLat, aLng] = points[i - 1];
    const dLat = points[i][0] - aLat;
    const dLng = points[i][1] - aLng;
    for (let j = 0, k = polygon.length - 1; j < polygon.length; k = j++) {
      const [pLng, pLat] = polygon[k];
      const eLat = polygon[j][1] - pLat;
      const eLng = polygon[j][0] - pLng;
      const cross = dLng * eLat - dLat * eLng;
      if (cross === 0) continue;
      const along = ((pLng - aLng) * eLat - (pLat - aLat) * eLng) / cross;
      const onSide = ((pLng - aLng) * dLat - (pLat - aLat) * dLng) / cross;
      if (along < 0 || along > 1 || onSide < 0 || onSide > 1) continue;
      cuts.push((reached[i - 1] + along * (reached[i] - reached[i - 1])) / length);
    }
  }
  cuts.sort((a, b) => a - b);

  // Which side it is on is read halfway between two cuts, never on the line.
  const sides: { at: number; inside: boolean }[] = [];
  let segment = 1;
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i] - cuts[i - 1] < SAME_PLACE) continue;
    const middle = ((cuts[i - 1] + cuts[i]) / 2) * length;
    while (segment < points.length - 1 && reached[segment] < middle) segment++;
    const span = reached[segment] - reached[segment - 1];
    const share = span === 0 ? 0 : (middle - reached[segment - 1]) / span;
    const [a, b] = [points[segment - 1], points[segment]];
    const inside = isInside([a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]);
    if (sides.at(-1)?.inside !== inside) sides.push({ at: cuts[i - 1], inside });
  }
  return sides;
}

/**
 * Manages geofence zones and emits enter/exit events as vehicles cross zone
 * boundaries. Uses ray-casting for point-in-polygon checks.
 *
 * Emits: 'geofence:event' (GeoFenceEvent) on each enter/exit transition, and
 * 'geofences' (GeoFence[], the whole list) when the set of zones changes.
 */
export class GeoFenceManager extends EventEmitter {
  /** Active and inactive zones keyed by fence id. */
  private readonly zones: Map<string, GeoFence> = new Map();
  /** The zones that are on, with the box around each. Rebuilt when the zones change. */
  private active: { zone: GeoFence; box: Bounds }[] = [];
  private changes = 0;

  /**
   * Per-vehicle zone membership: vehicleId → Set of fenceIds the vehicle is
   * currently inside. A vehicle inside none has no entry.
   */
  private readonly membership: Map<string, Set<string>> = new Map();

  /** `now`: what crossings are stamped with. The server passes the simulated timeline. */
  constructor(private readonly now: () => number = Date.now) {
    super();
  }

  // ─── Zone CRUD ────────────────────────────────────────────────────

  addZone(fence: GeoFence): void {
    this.zones.set(fence.id, fence);
    this.emitZones();
  }

  updateZone(id: string, patch: Partial<GeoFence>): GeoFence | null {
    const existing = this.zones.get(id);
    if (!existing) return null;
    const updated: GeoFence = { ...existing, ...patch, id };
    this.zones.set(id, updated);
    this.emitZones();
    return updated;
  }

  removeZone(id: string): boolean {
    const existed = this.zones.has(id);
    if (existed) {
      this.zones.delete(id);
      // Clean up membership tracking for this zone
      for (const [vehicleId, fences] of this.membership) {
        if (fences.delete(id) && fences.size === 0) this.membership.delete(vehicleId);
      }
      this.emitZones();
    }
    return existed;
  }

  /** Removes every zone and all membership tracking (e.g. on a map switch). */
  clear(): void {
    const hadZones = this.zones.size > 0;
    this.zones.clear();
    this.membership.clear();
    if (hadZones) this.emitZones();
  }

  /** Forgets which vehicle is in which zone: the vehicles were replaced. */
  forgetVehicles(): void {
    this.membership.clear();
  }

  /** Goes up whenever the zones change, so whoever watches vehicles can look again. */
  get revision(): number {
    return this.changes;
  }

  /** Whether any zone is on. */
  get isWatching(): boolean {
    return this.active.length > 0;
  }

  private emitZones(): void {
    this.changes++;
    this.active = this.getAllZones()
      .filter((zone) => zone.active)
      .map((zone) => ({ zone, box: zoneBounds(zone) }));
    this.emit("geofences", this.getAllZones());
  }

  getZone(id: string): GeoFence | undefined {
    return this.zones.get(id);
  }

  getAllZones(): GeoFence[] {
    return Array.from(this.zones.values());
  }

  /**
   * Flips the `active` flag of a zone.
   * Returns the updated zone, or null if not found.
   */
  toggleZone(id: string): GeoFence | null {
    const existing = this.zones.get(id);
    if (!existing) return null;
    const updated: GeoFence = { ...existing, active: !existing.active };
    this.zones.set(id, updated);
    this.emitZones();
    return updated;
  }

  // ─── Vehicle checking ─────────────────────────────────────────────

  /**
   * Checks where vehicles are now, for positions with nothing known about the
   * way in between. See {@link checkPaths}.
   */
  checkVehicles(vehicles: Iterable<Pick<VehicleDTO, "id" | "name" | "position">>): void {
    const now = this.now();
    const paths: DrivenPath[] = [];
    for (const { id, name, position } of vehicles) {
      paths.push({ vehicleId: id, vehicleName: name, points: [position], from: now, to: now });
    }
    this.checkPaths(paths);
  }

  /**
   * Whether {@link checkPaths} could have anything to say about a vehicle on this
   * path. Nearly always not, and this is quick to find out.
   */
  concerns(vehicleId: string, points: readonly Position[]): boolean {
    if (this.membership.has(vehicleId)) return true;
    for (const { box } of this.active) if (!passesBy(points, box)) return true;
    return false;
  }

  /**
   * Finds where each path crosses the edge of an active zone and emits a
   * `"geofence:event"` for every crossing, in the order they happened. Each one
   * is stamped with the time the vehicle was at the edge, taking its speed along
   * the path as constant. A zone passed through whole gives both events.
   */
  checkPaths(paths: Iterable<DrivenPath>): void {
    const crossings: { at: number; event: GeoFenceEvent }[] = [];
    for (const path of paths) {
      if (!this.concerns(path.vehicleId, path.points)) continue;
      for (const { zone, box } of this.active) this.findCrossings(path, zone, box, crossings);
    }
    crossings.sort((a, b) => a.at - b.at);
    for (const { event } of crossings) this.emit("geofence:event", event);
  }

  private findCrossings(
    path: DrivenPath,
    zone: GeoFence,
    box: Bounds,
    crossings: { at: number; event: GeoFenceEvent }[]
  ): void {
    const { vehicleId, vehicleName, points, from, to } = path;
    const zones = this.membership.get(vehicleId);
    const wasInside = zones?.has(zone.id) ?? false;
    const near = !passesBy(points, box);
    if (!near && !wasInside) return;

    let inside = wasInside;
    for (const side of near ? sidesAlong(points, zone.polygon) : [{ at: 0, inside: false }]) {
      if (side.inside === inside) continue;
      inside = side.inside;
      const at = from + side.at * (to - from);
      crossings.push({
        at,
        event: {
          type: "geofence:event",
          fenceId: zone.id,
          fenceName: zone.name,
          vehicleId,
          vehicleName,
          event: inside ? "enter" : "exit",
          timestamp: new Date(at).toISOString(),
        },
      });
    }

    if (inside === wasInside) return;
    if (inside) this.membership.set(vehicleId, (zones ?? new Set()).add(zone.id));
    else if (zones?.delete(zone.id) && zones.size === 0) this.membership.delete(vehicleId);
  }
}
