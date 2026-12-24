import { EventEmitter } from "events";
import type {
  ConditionDTO,
  ConditionSpec,
  DeviceFaultProfile,
  ParkSpec,
  VehicleType,
} from "../../types";
import { fmix32, hashSeed } from "../../utils/rng";

/**
 * Composable, time-bounded conditions.
 *
 * A condition is one situation applied to a set of vehicles for a while:
 * weak signal across a fleet, GPS drift on two trucks, a low battery on one
 * device, a vehicle parked until someone resumes it. Any number of them can be
 * active at once, and a vehicle under several gets all of them together:
 *
 * - Fault groups ({@link DeviceFaultProfile}) are LAYERED over the vehicle's
 *   base fault profile, group by group, in creation order. A later condition
 *   that sets `signal` replaces an earlier `signal` for that vehicle but
 *   leaves its `battery` alone. That is what makes "degraded signal + drift +
 *   low battery" three independent conditions instead of one hand-merged
 *   profile.
 * - `park` holds the vehicle where it is. Its stationary GPS wander is a
 *   `gpsDrift` layer placed BELOW the explicit fault layers, so an explicit
 *   drift condition wins over it.
 *
 * Time comes from the injected clock, so a headless run schedules conditions in
 * simulated time like everything else. A condition's clock is anchored lazily:
 * one created at boot starts counting at its first evaluation, which is after
 * the headless runners have swapped in the simulation clock.
 *
 * Determinism: targeting is a pure function of the selectors, the vehicle's
 * type and fleet, and (for `fraction`) a hash of the seed, the condition's key
 * and the vehicle id (FNV-1a, finalised with murmur3's fmix32 so sequential ids
 * spread evenly). The key is the caller's id when one was given, else the
 * spec's own content, so a re-run of the same scenario targets the same
 * vehicles however many conditions came before it. The seed is read once, when
 * the condition's clock is anchored, so a later seed change does not move a
 * running condition onto other vehicles. Generated ids are a counter, never
 * random, restarted by {@link clear}.
 *
 * Membership is evaluated per vehicle per report, O(live conditions). The
 * count is capped at {@link MAX_CONDITIONS}; it is not cached per tick.
 *
 * Published membership: once a condition's clock is anchored, its DTO carries
 * `vehicleIds`, the vehicles it holds, resolved with the same rule as the hot
 * path over the roster from {@link ConditionManagerOptions.vehicleIds}. It is
 * computed when the list is read or announced, never per tick. The owner of
 * the roster calls {@link vehiclesChanged} when vehicles come, go or change
 * fleet; that re-announces only when some condition's members moved.
 *
 * Emits `conditions` (the whole list) whenever the set changes: a condition
 * added, removed or expired, a boot condition's clock anchored, or a
 * condition's members moved.
 */

/** Most conditions held at once, from any source (env, REST, scenarios). */
export const MAX_CONDITIONS = 1000;

/** Stationary GPS wander correlation time for a parked device. */
const PARK_DRIFT_TAU_SECONDS = 60;
const DEFAULT_PARK_JITTER_METERS = 3;

export interface VehicleFacts {
  type?: VehicleType;
  fleetId?: string;
}

export interface ConditionManagerOptions {
  /** Clock behind `delayMs`/`durationMs`. Defaults to wall time. */
  now?: () => number;
  /** Seed behind `fraction` targeting. Read on every evaluation. */
  seed?: () => number | undefined;
  /** Type and fleet of a vehicle, for `vehicleTypes` / `fleetIds` targets. */
  vehicleFacts?: (vehicleId: string) => VehicleFacts | undefined;
  /** Every vehicle id in the simulation, for the published `vehicleIds`. */
  vehicleIds?: () => Iterable<string>;
  conditions?: ConditionSpec[];
}

interface ConditionRecord {
  spec: ConditionSpec;
  id: string;
  startsAt?: number;
  endsAt?: number;
  /** What `fraction` hashes: the caller's id, else the spec's content. */
  targetKey: string;
  /** Seed behind `fraction`, captured when the clock is anchored. */
  seed?: number;
  /** Park's stationary-drift layer, built once so its identity is stable. */
  parkLayer?: DeviceFaultProfile;
  vehicleIds?: Set<string>;
  fleetIds?: Set<string>;
  vehicleTypes?: Set<VehicleType>;
  /** Members last announced, to tell whether a roster change moved them. */
  announcedMembers?: string[];
}

export class ConditionManager extends EventEmitter {
  private records: ConditionRecord[] = [];
  private nextId = 1;
  private now: () => number;
  private readonly seed: () => number | undefined;
  private readonly vehicleFacts: (vehicleId: string) => VehicleFacts | undefined;
  private readonly vehicleIds: () => Iterable<string>;
  /** A boot condition was anchored since the last announcement. */
  private anchoredSinceAnnounce = false;
  /** The roster changed since the last announcement. */
  private rosterChanged = false;
  private announceQueued = false;

  constructor(options: ConditionManagerOptions = {}) {
    super();
    this.now = options.now ?? Date.now;
    this.seed = options.seed ?? (() => undefined);
    this.vehicleFacts = options.vehicleFacts ?? (() => undefined);
    this.vehicleIds = options.vehicleIds ?? (() => []);
    // Boot conditions stay unanchored until first evaluated (see class doc).
    for (const spec of options.conditions ?? []) this.insert(spec, false);
  }

  /** Replaces the clock. Conditions already anchored keep their times. */
  setTimeSource(now: () => number): void {
    this.now = now;
  }

  // ─── Queries ──────────────────────────────────────────────────────

  /** True while any condition (scheduled or active) exists. Cheap: hot path. */
  hasAny(): boolean {
    return this.records.length > 0;
  }

  /**
   * Every live condition, expired ones pruned. Reading does not anchor a
   * boot condition's clock: it stays `pending` until first evaluated.
   */
  list(): ConditionDTO[] {
    const now = this.now();
    this.prune(now);
    return this.records.map((r) => this.toDTO(r, now));
  }

  get(id: string): ConditionDTO | undefined {
    const now = this.now();
    this.prune(now);
    const record = this.records.find((r) => r.id === id);
    return record ? this.toDTO(record, now) : undefined;
  }

  /**
   * Fault layers active for a vehicle at `now`, lowest priority first: park
   * drift layers, then explicit fault layers in creation order.
   */
  faultLayers(vehicleId: string, now: number): DeviceFaultProfile[] {
    if (this.records.length === 0) return [];
    this.prune(now);
    const parkLayers: DeviceFaultProfile[] = [];
    const faultLayers: DeviceFaultProfile[] = [];
    for (const record of this.records) {
      if (!this.isActive(record, now) || !this.targets(record, vehicleId)) continue;
      if (record.parkLayer) parkLayers.push(record.parkLayer);
      if (record.spec.faults) faultLayers.push(record.spec.faults);
    }
    if (parkLayers.length === 0) return faultLayers;
    return faultLayers.length === 0 ? parkLayers : [...parkLayers, ...faultLayers];
  }

  /** The park spec holding a vehicle at `now`, or undefined when it may move. */
  parkFor(vehicleId: string, now: number): ParkSpec | undefined {
    if (this.records.length === 0) return undefined;
    this.prune(now);
    for (const record of this.records) {
      if (!record.spec.park) continue;
      if (this.isActive(record, now) && this.targets(record, vehicleId)) return record.spec.park;
    }
    return undefined;
  }

  // ─── Mutations ────────────────────────────────────────────────────

  /**
   * Vehicles came, went or changed fleet. Re-announces the list once, after
   * the current burst (a boot load adds vehicles one by one), and only when
   * some anchored condition's members moved.
   */
  vehiclesChanged(): void {
    if (this.records.length === 0) return;
    this.rosterChanged = true;
    this.queueAnnounce();
  }

  /**
   * Adds a validated condition, anchored at the current time. Throws
   * {@link ConditionConflictError} when the id is already taken and
   * {@link ConditionLimitError} when {@link MAX_CONDITIONS} are already held.
   */
  add(spec: ConditionSpec): ConditionDTO {
    const record = this.insert(spec, true);
    this.publish();
    return this.toDTO(record, this.now());
  }

  /** Removes one condition. Returns false when there was none with that id. */
  remove(id: string): boolean {
    const index = this.records.findIndex((r) => r.id === id);
    if (index === -1) return false;
    this.records.splice(index, 1);
    this.publish();
    return true;
  }

  /** Removes every condition and restarts generated ids. Returns how many there were. */
  clear(): number {
    const count = this.records.length;
    this.records = [];
    this.nextId = 1;
    if (count > 0) this.publish();
    return count;
  }

  /** Removes the conditions that park vehicles. Returns how many there were. */
  clearParking(): number {
    const count = this.records.length;
    this.records = this.records.filter((r) => !r.spec.park);
    const removed = count - this.records.length;
    if (removed > 0) this.publish();
    return removed;
  }

  // ─── Internals ────────────────────────────────────────────────────

  private insert(spec: ConditionSpec, anchorNow: boolean): ConditionRecord {
    if (this.records.length >= MAX_CONDITIONS) {
      throw new ConditionLimitError(
        `At most ${MAX_CONDITIONS} conditions can be held at once; remove some first`
      );
    }
    let id = spec.id;
    if (id !== undefined) {
      if (this.records.some((r) => r.id === id)) {
        throw new ConditionConflictError(`Condition "${id}" already exists`);
      }
    } else {
      do id = `c${this.nextId++}`;
      while (this.records.some((r) => r.id === id));
    }
    const jitter = spec.park ? (spec.park.jitterMeters ?? DEFAULT_PARK_JITTER_METERS) : 0;
    const record: ConditionRecord = {
      spec: { ...spec, id },
      id,
      targetKey: spec.id ?? canonicalJson(spec),
      ...(jitter > 0
        ? {
            parkLayer: {
              gpsDrift: { sigmaMeters: jitter, tauSeconds: PARK_DRIFT_TAU_SECONDS },
            },
          }
        : {}),
      ...(spec.target.vehicleIds ? { vehicleIds: new Set(spec.target.vehicleIds) } : {}),
      ...(spec.target.fleetIds ? { fleetIds: new Set(spec.target.fleetIds) } : {}),
      ...(spec.target.vehicleTypes ? { vehicleTypes: new Set(spec.target.vehicleTypes) } : {}),
    };
    if (anchorNow) this.anchor(record, this.now());
    this.records.push(record);
    return record;
  }

  private anchor(record: ConditionRecord, now: number): void {
    if (record.startsAt !== undefined) return;
    record.seed = this.seed() ?? 0;
    record.startsAt = now + (record.spec.delayMs ?? 0);
    if (record.spec.durationMs !== undefined) {
      record.endsAt = record.startsAt + record.spec.durationMs;
    }
  }

  private isActive(record: ConditionRecord, now: number): boolean {
    if (record.startsAt === undefined) {
      this.anchor(record, now);
      // A boot condition just started counting: announce its times and members.
      this.anchoredSinceAnnounce = true;
      this.queueAnnounce();
    }
    return (
      now >= (record.startsAt as number) && (record.endsAt === undefined || now < record.endsAt)
    );
  }

  /**
   * Drops expired conditions, announcing the new set when any went. Does not
   * anchor: an unanchored condition has no end yet.
   */
  private prune(now: number): void {
    let expired = false;
    for (const record of this.records) {
      if (record.endsAt !== undefined && now >= record.endsAt) expired = true;
    }
    if (!expired) return;
    this.records = this.records.filter((r) => r.endsAt === undefined || now < r.endsAt);
    this.publish();
  }

  private targets(record: ConditionRecord, vehicleId: string): boolean {
    const target = record.spec.target;
    let matched = target.all === true || (record.vehicleIds?.has(vehicleId) ?? false);
    if (!matched && (record.fleetIds || record.vehicleTypes)) {
      const facts = this.vehicleFacts(vehicleId);
      matched =
        (facts?.fleetId !== undefined && (record.fleetIds?.has(facts.fleetId) ?? false)) ||
        (facts?.type !== undefined && (record.vehicleTypes?.has(facts.type) ?? false));
    }
    if (!matched) return false;
    if (target.fraction === undefined || target.fraction >= 1) return true;
    const seed = record.seed ?? this.seed() ?? 0;
    const h = fmix32(hashSeed(seed, `${record.targetKey}|${vehicleId}`));
    return h / 4294967296 < target.fraction;
  }

  /** Vehicles the condition holds now, in roster order. */
  private membersOf(record: ConditionRecord): string[] {
    const members: string[] = [];
    for (const vehicleId of this.vehicleIds()) {
      if (this.targets(record, vehicleId)) members.push(vehicleId);
    }
    return members;
  }

  private toDTO(record: ConditionRecord, now: number, members?: string[]): ConditionDTO {
    let state: ConditionDTO["state"];
    if (record.startsAt === undefined) state = "pending";
    else state = now >= record.startsAt ? "active" : "scheduled";
    return {
      ...record.spec,
      id: record.id,
      ...(record.startsAt !== undefined ? { startsAt: record.startsAt } : {}),
      ...(record.endsAt !== undefined ? { endsAt: record.endsAt } : {}),
      state,
      // Membership needs the seed captured at anchoring, so a pending
      // condition has none yet.
      ...(record.startsAt !== undefined ? { vehicleIds: members ?? this.membersOf(record) } : {}),
    };
  }

  private queueAnnounce(): void {
    if (this.announceQueued) return;
    this.announceQueued = true;
    queueMicrotask(() => {
      this.announceQueued = false;
      this.announce();
    });
  }

  /** Publishes after an anchoring or a roster change, when it changed anything. */
  private announce(): void {
    if (!this.anchoredSinceAnnounce && !this.rosterChanged) return;
    let changed = this.anchoredSinceAnnounce;
    this.anchoredSinceAnnounce = false;
    this.rosterChanged = false;
    if (this.listenerCount("conditions") === 0) return;
    const members = new Map<ConditionRecord, string[]>();
    for (const record of this.records) {
      if (record.startsAt === undefined) continue;
      const next = this.membersOf(record);
      members.set(record, next);
      if (!changed && !sameIds(record.announcedMembers, next)) changed = true;
    }
    if (changed) this.publish(members);
  }

  private publish(members?: Map<ConditionRecord, string[]>): void {
    // Whatever was waiting to be announced goes out with this list.
    this.anchoredSinceAnnounce = false;
    this.rosterChanged = false;
    if (this.listenerCount("conditions") === 0) return;
    const now = this.now();
    const list = this.records.map((r) => {
      const dto = this.toDTO(r, now, members?.get(r));
      r.announcedMembers = dto.vehicleIds;
      return dto;
    });
    this.emit("conditions", list);
  }
}

/** Thrown by {@link ConditionManager.add} when {@link MAX_CONDITIONS} are already held. */
export class ConditionLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConditionLimitError";
  }
}

function sameIds(a: string[] | undefined, b: string[]): boolean {
  if (a === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** JSON with object keys sorted, so equal specs give equal strings. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : v
  );
}

/** Thrown by {@link ConditionManager.add} when the requested id is taken. */
export class ConditionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConditionConflictError";
  }
}
