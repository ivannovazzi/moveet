import type { VehicleDefinition } from "@moveet/shared-types";
import type { VehicleDTO } from "../../types";

/**
 * Numbers every vehicle the fan-out has seen, so per-client state can live in
 * typed arrays and binary frames can name a vehicle in four bytes.
 *
 * A handle is valid for one `epoch`. A simulation reset starts a new one,
 * which is also what keeps the table from growing with every roster change.
 */
export class VehicleHandles {
  private byId = new Map<string, number>();
  private definitions: VehicleDefinition[] = [];
  private revisions: number[] = [];
  private currentEpoch = Math.floor(Math.random() * 0xffffffff);

  get epoch(): number {
    return this.currentEpoch;
  }

  get size(): number {
    return this.definitions.length;
  }

  /** The vehicle's handle; notes a changed name, type or fleet on the way. */
  resolve(vehicle: VehicleDTO): number {
    const { id, name, type, fleetId } = vehicle;
    const handle = this.byId.get(id);
    if (handle === undefined) {
      const next = this.definitions.length;
      this.byId.set(id, next);
      this.definitions.push({ handle: next, id, name, type, fleetId });
      this.revisions.push(1);
      return next;
    }
    const known = this.definitions[handle];
    if (known.name !== name || known.type !== type || known.fleetId !== fleetId) {
      this.definitions[handle] = { handle, id, name, type, fleetId };
      this.revisions[handle]++;
    }
    return handle;
  }

  /** The handle of a vehicle that was resolved before. */
  of(id: string): number | undefined {
    return this.byId.get(id);
  }

  definition(handle: number): VehicleDefinition {
    return this.definitions[handle];
  }

  /** Counts up from 1 each time the definition changes. */
  revision(handle: number): number {
    return this.revisions[handle];
  }

  /** Forget every vehicle and start a new epoch. */
  reset(): void {
    this.byId = new Map();
    this.definitions = [];
    this.revisions = [];
    this.currentEpoch = (this.currentEpoch + 1) >>> 0;
  }
}
