/**
 * Deterministic synthetic city + fleet for the scale benchmarks.
 *
 * No simulator, no routing, no network file: vehicles shuttle along a street
 * grid at constant speed, so two runs with the same arguments put exactly the
 * same work on the wire and on the map. Only the timing is measured.
 */
import type { VehicleDTO, VehicleType } from "@moveet/shared-types";

const CENTER_LAT = -1.286;
const CENTER_LNG = 36.82;
const METERS_PER_DEGREE = 111_320;
const TYPES: VehicleType[] = ["car", "truck", "motorcycle", "ambulance", "bus"];

/** Mulberry32: small, seedable, good enough to scatter vehicles. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface FleetSummary {
  id: string;
  name: string;
  color: string;
  source: "local";
  vehicleIds: string[];
}

export class SyntheticFleet {
  readonly half: number;
  readonly fleets: FleetSummary[];
  private readonly along: Float64Array;
  private readonly line: Float64Array;
  private readonly speed: Float64Array;
  private readonly horizontal: Uint8Array;
  private readonly direction: Int8Array;
  private readonly parked: Uint8Array;

  constructor(
    readonly count: number,
    /** Side of the square city, in metres. */
    readonly spanMeters: number,
    private readonly blocks = 40
  ) {
    const random = rng(42);
    this.half = spanMeters / 2;
    this.along = new Float64Array(count);
    this.line = new Float64Array(count);
    this.speed = new Float64Array(count);
    this.horizontal = new Uint8Array(count);
    this.direction = new Int8Array(count);
    this.parked = new Uint8Array(count);
    const colors = ["#3b82f6", "#22c55e", "#eab308", "#ec4899"];
    this.fleets = colors.map((color, i) => ({
      id: `fleet-${i}`,
      name: `Fleet ${i}`,
      color,
      source: "local",
      vehicleIds: [],
    }));
    for (let i = 0; i < count; i++) {
      this.along[i] = (random() * 2 - 1) * this.half;
      this.line[i] = (Math.round(random() * blocks) / blocks) * spanMeters - this.half;
      this.speed[i] = 20 + random() * 40; // km/h
      this.horizontal[i] = random() < 0.5 ? 1 : 0;
      this.direction[i] = random() < 0.5 ? 1 : -1;
      // A tenth of the fleet stands still, so delta filtering has work to do.
      this.parked[i] = random() < 0.1 ? 1 : 0;
      if (i % 2 === 0) this.fleets[(i / 2) % colors.length].vehicleIds.push(this.id(i));
    }
  }

  private id(i: number): string {
    return `vehicle-${i}`;
  }

  /** Move every vehicle on by `ms`, turning round at the city limits. */
  advance(ms: number): void {
    for (let i = 0; i < this.count; i++) {
      if (this.parked[i]) continue;
      const next = this.along[i] + this.direction[i] * (this.speed[i] / 3.6) * (ms / 1000);
      if (next > this.half || next < -this.half) this.direction[i] = -this.direction[i] as 1 | -1;
      else this.along[i] = next;
    }
  }

  vehicle(i: number): VehicleDTO {
    const horizontal = this.horizontal[i] === 1;
    const x = horizontal ? this.along[i] : this.line[i];
    const y = horizontal ? this.line[i] : this.along[i];
    const forward = this.direction[i] === 1;
    return {
      id: this.id(i),
      name: `Unit ${i}`,
      type: TYPES[i % TYPES.length],
      position: toLatLng(x, y),
      speed: this.parked[i] ? 0 : this.speed[i],
      heading: horizontal ? (forward ? 90 : 270) : forward ? 0 : 180,
      ...(i % 2 === 0 ? { fleetId: `fleet-${(i / 2) % this.fleets.length}` } : {}),
      ...(this.parked[i] ? {} : { etaSeconds: 60 + (i % 900) }),
    };
  }

  snapshot(): VehicleDTO[] {
    return Array.from({ length: this.count }, (_, i) => this.vehicle(i));
  }

  /** `GET /roads`: one row is enough for the UI to call its data ready. */
  roads(): object[] {
    return [
      {
        name: "Street h0",
        nodeIds: [],
        streets: [[toLatLng(-this.half, 0), toLatLng(this.half, 0)]],
      },
    ];
  }

  /** The street grid as the GeoJSON `GET /network` serves. */
  network(): object {
    const features: object[] = [];
    const steps = 20;
    for (let b = 0; b <= this.blocks; b++) {
      const offset = (b / this.blocks) * this.spanMeters - this.half;
      for (const horizontal of [true, false]) {
        const coordinates = Array.from({ length: steps + 1 }, (_, s) => {
          const t = (s / steps) * this.spanMeters - this.half;
          const [lat, lng] = horizontal ? toLatLng(t, offset) : toLatLng(offset, t);
          return [lng, lat];
        });
        const streetId = `${horizontal ? "h" : "v"}${b}`;
        features.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates },
          properties: {
            id: streetId,
            streetId,
            name: `Street ${streetId}`,
            type: b % 10 === 0 ? "highway" : "street",
            highway: b % 10 === 0 ? "primary" : "residential",
          },
        });
      }
    }
    return { type: "FeatureCollection", features };
  }
}

function toLatLng(x: number, y: number): [number, number] {
  const lat = CENTER_LAT + y / METERS_PER_DEGREE;
  const lng = CENTER_LNG + x / (METERS_PER_DEGREE * Math.cos((CENTER_LAT * Math.PI) / 180));
  return [lat, lng];
}
