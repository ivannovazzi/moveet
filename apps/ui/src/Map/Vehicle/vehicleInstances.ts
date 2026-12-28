/**
 * The GPU's view of the visible vehicles: one row per instance, in typed arrays
 * that are allocated once, rewritten in place and handed to deck.gl as binary
 * attributes.
 *
 * deck.gl compares each attribute by the object describing it and uploads when
 * that object is a new one. So what moves (position, rotation) gets a new
 * description every publish, and what only depends on which vehicles are visible
 * and how they look (icon, colour) gets one when that changes.
 */
import type { VehicleStyles } from "./vehicleStyles";
import { IDLE_ICON_ALPHA, MOVING_ICON_ALPHA } from "./vehicleAppearance";

interface Attribute {
  value: Float32Array | Float64Array | Uint8Array;
  size: number;
  /** Bytes that stand for 0 to 1, as colours do. */
  normalized?: boolean;
}

/** deck.gl's binary form of a layer's `data`. */
export interface BinaryData {
  length: number;
  attributes: Record<string, Attribute>;
}

/** Row width of the icon layer's `instanceIconDefs`. */
export const ICON_DEF_SIZE = 7;
/** Row width of the mesh layer's `instanceModelMatrix`: 3x3, then translation. */
const MATRIX_SIZE = 12;

abstract class Instances {
  count = 0;
  /** The store slot drawn at each instance index. */
  slots = new Int32Array(0);
  /** [lng, lat, 0] per instance. 64 bit: at 32 a vehicle would shake by half a metre. */
  protected positions = new Float64Array(0);
  protected colors = new Uint8Array(0);
  private reordered = true;
  private lastCount = 0;
  /** The `revision` of the looks the buffers were last written with. */
  private styled = -1;

  /** Start over with room for `capacity` vehicles. */
  begin(capacity: number): void {
    if (capacity > this.slots.length) {
      this.slots = new Int32Array(capacity);
      this.positions = new Float64Array(capacity * 3);
      this.colors = new Uint8Array(capacity * 4);
      this.allocate(capacity);
      this.reordered = true;
    }
    this.lastCount = this.count;
    this.count = 0;
  }

  /**
   * Append a vehicle at its position, turned `angle` degrees counterclockwise
   * and drawn at `size`: times life-size for a mesh, pixels for a sprite.
   */
  add(slot: number, lng: number, lat: number, angle: number, size: number): void {
    const i = this.count++;
    if (this.slots[i] !== slot) {
      this.slots[i] = slot;
      this.reordered = true;
    }
    this.positions[i * 3] = lng;
    this.positions[i * 3 + 1] = lat;
    this.place(i, angle, size);
  }

  /** Whether other vehicles are listed than in the last `data`, or in another order. */
  get isReordered(): boolean {
    return this.reordered || this.count !== this.lastCount;
  }

  /** Whether `data` is about to write the looks again for this `revision`. */
  needsLooks(revision: number): boolean {
    return revision !== this.styled || this.isReordered;
  }

  /**
   * Whether the looks have to be written again, being of an older `revision` or
   * for other vehicles; clears the reason to.
   */
  protected takeStale(revision: number): boolean {
    const stale = this.needsLooks(revision);
    this.styled = revision;
    this.reordered = false;
    return stale;
  }

  protected rows<T extends Float32Array | Float64Array | Uint8Array>(value: T, size: number) {
    return { value: value.subarray(0, this.count * size), size } as Attribute;
  }

  protected colorRows(): Attribute {
    return { ...this.rows(this.colors, 4), normalized: true };
  }

  protected abstract allocate(capacity: number): void;
  protected abstract place(index: number, angle: number, size: number): void;
}

/** Instances of the sprite layer. */
export class SpriteInstances extends Instances {
  private angles = new Float32Array(0);
  private sizes = new Float32Array(0);
  private iconDefs = new Float32Array(0);
  private looks: Record<string, Attribute> = {};

  /**
   * The finished rows. `revision` counts the changes of the vehicles' looks and
   * of the atlas; `iconDefOf` gives a slot's row of the icon atlas and `strengthOf`
   * how much of its opacity a vehicle keeps.
   */
  data(
    styles: VehicleStyles,
    revision: number,
    iconDefOf: (slot: number) => Float32Array,
    strengthOf: (slot: number) => number = () => 1
  ): BinaryData {
    if (this.takeStale(revision)) {
      this.colors.fill(255, 0, this.count * 4);
      for (let i = 0; i < this.count; i++) {
        const slot = this.slots[i];
        // The sprite carries the colour; white at less than full alpha dims it.
        const alpha = styles.idle[slot] ? IDLE_ICON_ALPHA : MOVING_ICON_ALPHA;
        this.colors[i * 4 + 3] = alpha * strengthOf(slot);
        this.iconDefs.set(iconDefOf(slot), i * ICON_DEF_SIZE);
      }
      this.looks = {
        instanceColors: this.colorRows(),
        instanceIconDefs: this.rows(this.iconDefs, ICON_DEF_SIZE),
      };
    }
    return {
      length: this.count,
      attributes: {
        instancePositions: this.rows(this.positions, 3),
        instanceAngles: this.rows(this.angles, 1),
        instanceSizes: this.rows(this.sizes, 1),
        ...this.looks,
      },
    };
  }

  protected allocate(capacity: number): void {
    this.angles = new Float32Array(capacity);
    this.sizes = new Float32Array(capacity);
    this.iconDefs = new Float32Array(capacity * ICON_DEF_SIZE);
  }

  protected place(index: number, angle: number, size: number): void {
    this.angles[index] = angle;
    this.sizes[index] = size;
  }
}

/** Instances of one vehicle type's mesh layer. */
export class MeshInstances extends Instances {
  private matrices = new Float32Array(0);
  private looks: Record<string, Attribute> = {};

  data(styles: VehicleStyles, revision: number): BinaryData {
    if (this.takeStale(revision)) {
      for (let i = 0; i < this.count; i++) {
        this.colors.set(styles.meshColorOf(this.slots[i]), i * 4);
      }
      this.looks = { instanceColors: this.colorRows() };
    }
    return {
      length: this.count,
      attributes: {
        instancePositions: this.rows(this.positions, 3),
        instanceModelMatrix: this.rows(this.matrices, MATRIX_SIZE),
        ...this.looks,
      },
    };
  }

  protected allocate(capacity: number): void {
    this.matrices = new Float32Array(capacity * MATRIX_SIZE);
  }

  /** Vehicles stay level, so the matrix is a turn about the vertical axis, times the size. */
  protected place(index: number, angle: number, size: number): void {
    const radians = (angle * Math.PI) / 180;
    const sin = Math.sin(radians) * size;
    const cos = Math.cos(radians) * size;
    const at = index * MATRIX_SIZE;
    this.matrices[at] = cos;
    this.matrices[at + 1] = sin;
    this.matrices[at + 3] = -sin;
    this.matrices[at + 4] = cos;
    this.matrices[at + 8] = size;
  }
}
