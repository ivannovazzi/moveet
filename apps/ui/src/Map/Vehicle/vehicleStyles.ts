/**
 * Per-vehicle appearance under the vehicle store's slots: whether a filter
 * hides it, its colour, its mesh, its condition mark.
 *
 * None of this depends on where a vehicle is, so it is worked out when the
 * vehicle, its fleet, the filters or the marks change, and only looked up while
 * vehicles move.
 */
import type { Fleet, VehicleType } from "@/types";
import type { vehicleStore, VehicleInfo } from "../../hooks/vehicleStore";
import type { VehicleMark } from "../../lib/conditions";
import {
  IDLE_SPEED_KMH,
  defaultColorForType,
  meshColorFor,
  paintForId,
  resolveCSSColor,
  type RGBA,
} from "./vehicleAppearance";
import { MESH_VEHICLE_TYPES, meshTypeFor } from "./vehicleMeshes";

/** Everything outside the store that decides how vehicles look. */
export interface StyleInputs {
  fleets: ReadonlyMap<string, Fleet>;
  hiddenFleets: ReadonlySet<string>;
  hiddenTypes: ReadonlySet<VehicleType>;
  marks: ReadonlyMap<string, VehicleMark> | undefined;
}

export class VehicleStyles {
  /** 1 when a fleet or type filter hides the vehicle. */
  hidden = new Uint8Array(0);
  /** 1 below walking pace. */
  idle = new Uint8Array(0);
  /** Condition mark (0 none, 1 condition, 2 parked). */
  mark = new Uint8Array(0);
  /** Index into `MESH_VEHICLE_TYPES`. */
  mesh = new Uint8Array(0);

  private infos: (VehicleInfo | undefined)[] = [];
  private colors: string[] = [];
  private meshColors: (RGBA | undefined)[] = [];
  private inputs: StyleInputs | null = null;

  /** Catch up with the store and `inputs`. Returns whether anything looks different. */
  refresh(store: typeof vehicleStore, inputs: StyleInputs): boolean {
    if (store.lat.length > this.hidden.length) this.grow(store.lat.length);
    const last = this.inputs;
    const all =
      last === null ||
      last.fleets !== inputs.fleets ||
      last.hiddenFleets !== inputs.hiddenFleets ||
      last.hiddenTypes !== inputs.hiddenTypes ||
      last.marks !== inputs.marks;
    this.inputs = inputs;

    let changed = all;
    for (let slot = 0; slot < store.slots; slot++) {
      const info = store.infoAt(slot);
      if (!info) continue;
      // Infos are replaced, never mutated, so identity is the whole check.
      if (all || info !== this.infos[slot]) {
        this.restyle(slot, info, inputs);
        changed = true;
      }
      const idle = store.speed[slot] < IDLE_SPEED_KMH ? 1 : 0;
      if (idle !== this.idle[slot]) {
        this.idle[slot] = idle;
        this.meshColors[slot] = undefined;
        changed = true;
      }
    }
    return changed;
  }

  /** The sprite's body colour, resolved. */
  colorOf(slot: number): string {
    return this.colors[slot];
  }

  /** The mesh's colour: an interned reference, worked out on first use. */
  meshColorOf(slot: number): RGBA {
    let color = this.meshColors[slot];
    if (!color) {
      const id = this.infos[slot]?.id ?? "";
      color = meshColorFor(this.colors[slot], this.idle[slot] === 1, paintForId(id));
      this.meshColors[slot] = color;
    }
    return color;
  }

  private restyle(slot: number, info: VehicleInfo, inputs: StyleInputs): void {
    const type = info.type || "car";
    const fleet = inputs.fleets.get(info.id);
    const hidden =
      (fleet !== undefined && inputs.hiddenFleets.has(fleet.id)) || inputs.hiddenTypes.has(type);
    this.infos[slot] = info;
    this.hidden[slot] = hidden ? 1 : 0;
    this.mark[slot] = inputs.marks?.get(info.id) ?? 0;
    this.mesh[slot] = MESH_VEHICLE_TYPES.indexOf(meshTypeFor(type));
    this.colors[slot] = fleet ? resolveCSSColor(fleet.color) : defaultColorForType(type);
    this.meshColors[slot] = undefined;
  }

  private grow(size: number): void {
    const widen = (from: Uint8Array) => {
      const to = new Uint8Array(size);
      to.set(from);
      return to;
    };
    this.hidden = widen(this.hidden);
    this.idle = widen(this.idle);
    this.mark = widen(this.mark);
    this.mesh = widen(this.mesh);
  }
}
