/** Counts the fleet into hexagons, a part of it per frame. */
import type { Fleet, VehicleType } from "@/types";
import type { VehicleInfo } from "@/hooks/vehicleStore";
import { HexCount, type GroundPlane } from "./hexCount";

export interface FleetFilter {
  fleets: ReadonlyMap<string, Fleet>;
  hiddenFleets: ReadonlySet<string>;
  hiddenTypes: ReadonlySet<VehicleType>;
}

/** The vehicle store, as far as this reads it. */
interface Store {
  slots: number;
  lat: ArrayLike<number>;
  lng: ArrayLike<number>;
  infoAt: (slot: number) => VehicleInfo | undefined;
}

export class FleetCount {
  /** The last whole count and the one before it. */
  now = new HexCount();
  before = new HexCount();
  isCounting = false;
  /** The filter of the running or the last count. */
  filter: FleetFilter | null = null;

  private next = new HexCount();
  private slot = 0;
  private slots = 0;
  // Whether a filter hides a vehicle only changes with the filter or its info,
  // which is replaced and never written to.
  private infos: (VehicleInfo | undefined)[] = [];
  private hidden: boolean[] = [];

  constructor(private readonly plane: GroundPlane) {}

  /** Begin a count in hexagons of `meters` from middle to corner, dropping one that runs. */
  begin(meters: number, filter: FleetFilter, slots: number): void {
    if (filter !== this.filter) this.infos.length = 0;
    this.filter = filter;
    this.slot = 0;
    this.slots = slots;
    this.isCounting = true;
    this.next.begin(meters * this.plane.unitsPerMeter, slots);
  }

  /** Count the next `most` vehicles. Returns whether that was all. */
  proceed(store: Store, most: number): boolean {
    const { plane, next, infos, hidden } = this;
    const { lat, lng } = store;
    const end = Math.min(this.slots, store.slots, this.slot + most);
    for (let slot = this.slot; slot < end; slot++) {
      const info = store.infoAt(slot);
      if (info !== infos[slot]) {
        infos[slot] = info;
        hidden[slot] = !info || this.hides(info);
      }
      if (!info || hidden[slot]) continue;
      if (lat[slot] === 0 && lng[slot] === 0) continue; // not placed yet
      next.add(plane.x(lng[slot]), plane.y(lat[slot]));
    }
    this.slot = end;
    if (end < Math.min(this.slots, store.slots)) return false;
    this.next = this.before;
    this.before = this.now;
    this.now = next;
    this.isCounting = false;
    return true;
  }

  private hides(info: VehicleInfo): boolean {
    const { fleets, hiddenFleets, hiddenTypes } = this.filter as FleetFilter;
    const fleet = fleets.get(info.id);
    return (
      (fleet !== undefined && hiddenFleets.has(fleet.id)) || hiddenTypes.has(info.type || "car")
    );
  }
}
