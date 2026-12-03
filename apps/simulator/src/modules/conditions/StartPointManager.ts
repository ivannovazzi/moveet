import type { Position, StartPoint, VehicleType } from "../../types";
import { hashSeed, mulberry32 } from "../../utils/rng";

/** Metres per degree of latitude (spherical approximation). */
const METERS_PER_DEG_LAT = 111_320;

/** Where one vehicle enters the map, resolved from the start-point list. */
export interface Placement {
  /** [latitude, longitude] before snapping to the road network. */
  position: Position;
  heading?: number;
  destination?: Position;
}

export interface StartPointManagerOptions {
  startPoints?: StartPoint[];
  /** Seed behind the `spreadMeters` scatter. Read on every resolve. */
  seed?: () => number | undefined;
}

/**
 * Chooses where vehicles enter the map.
 *
 * With no start points (the default) {@link resolve} returns undefined and the
 * vehicle gets the usual random spawn (or its source position, for a roster
 * from the adapter). A matching start point wins over both.
 *
 * Matching goes by specificity, not list order: an entry naming the vehicle id
 * beats one naming its type, which beats an `all` entry. Among entries of the
 * same specificity the first one listed wins.
 *
 * The scatter applied by `spreadMeters` is a pure function of the seed and the
 * vehicle id, so a seeded run places every vehicle in the same spot each time.
 */
export class StartPointManager {
  private points: StartPoint[];
  private readonly seed: () => number | undefined;

  constructor(options: StartPointManagerOptions = {}) {
    this.points = [...(options.startPoints ?? [])];
    this.seed = options.seed ?? (() => undefined);
  }

  get(): StartPoint[] {
    return [...this.points];
  }

  /** Replaces the list. Applies to vehicles placed from now on (spawn, reset). */
  set(points: StartPoint[]): StartPoint[] {
    this.points = [...points];
    return this.get();
  }

  /** The start point governing a vehicle, by specificity. */
  match(vehicleId: string, type: VehicleType | undefined): StartPoint | undefined {
    if (this.points.length === 0) return undefined;
    return (
      this.points.find((p) => p.vehicleIds?.includes(vehicleId)) ??
      (type !== undefined ? this.points.find((p) => p.vehicleTypes?.includes(type)) : undefined) ??
      this.points.find((p) => p.all === true)
    );
  }

  resolve(vehicleId: string, type: VehicleType | undefined): Placement | undefined {
    const point = this.match(vehicleId, type);
    if (!point) return undefined;
    return {
      position: this.scatter(point, vehicleId),
      ...(point.heading !== undefined ? { heading: point.heading } : {}),
      ...(point.destination !== undefined ? { destination: point.destination } : {}),
    };
  }

  /** Uniform over the disc of radius `spreadMeters`, deterministic per vehicle. */
  private scatter(point: StartPoint, vehicleId: string): Position {
    const spread = point.spreadMeters ?? 0;
    if (spread <= 0) return point.position;
    const stream = mulberry32(hashSeed(this.seed() ?? 0, `spread|${vehicleId}`));
    const distance = spread * Math.sqrt(stream.next());
    const bearing = stream.next() * 2 * Math.PI;
    const [lat, lon] = point.position;
    const cosLat = Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
    return [
      lat + (Math.cos(bearing) * distance) / METERS_PER_DEG_LAT,
      lon + (Math.sin(bearing) * distance) / (METERS_PER_DEG_LAT * cosLat),
    ];
  }
}
