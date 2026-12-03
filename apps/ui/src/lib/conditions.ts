import type {
  ConditionDTO,
  ConditionSpec,
  ConditionTarget,
  DeviceFaultProfile,
  VehicleType,
} from "@moveet/shared-types";

/**
 * Pure helpers for conditions: what a condition is doing right now, how to say
 * it in a row, and which vehicles it holds.
 *
 * The simulator broadcasts the list on create, remove and expiry, but NOT when
 * a delayed condition starts (`scheduled` -> `active` happens on its own
 * clock). So the phase is computed here from `startsAt`/`endsAt` against the
 * client's clock rather than trusted from `state`, and a condition whose end
 * has passed reads as `expired` until the simulator's next broadcast drops it.
 */

export type ConditionPhase = "pending" | "scheduled" | "active" | "expired";

export function conditionPhase(condition: ConditionDTO, now: number): ConditionPhase {
  if (condition.endsAt !== undefined && now >= condition.endsAt) return "expired";
  if (condition.state === "pending" || condition.startsAt === undefined) return "pending";
  return now >= condition.startsAt ? "active" : "scheduled";
}

/** `45s`, `4m 05s`, `1h 03m`. Never negative. */
export function formatSpan(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** The timing half of a row: when it starts, when it ends, or that it does not. */
export function conditionTiming(condition: ConditionDTO, now: number): string {
  switch (conditionPhase(condition, now)) {
    case "expired":
      return "ended";
    case "pending":
      return "waits for the first tick";
    case "scheduled": {
      const startsIn = formatSpan((condition.startsAt as number) - now);
      return condition.durationMs !== undefined
        ? `starts in ${startsIn} · runs ${formatSpan(condition.durationMs)}`
        : `starts in ${startsIn}`;
    }
    case "active":
      return condition.endsAt !== undefined
        ? `${formatSpan(condition.endsAt - now)} left`
        : "until removed";
  }
}

/** Operator words for each fault group a condition can arm. */
export const FAULT_GROUP_LABEL: Record<keyof DeviceFaultProfile, string> = {
  frozenGps: "frozen GPS",
  clockSkew: "clock skew",
  duplicate: "duplicates",
  outOfOrder: "reordered",
  battery: "battery",
  teleport: "spoofed",
  gpsDrift: "GPS drift",
  signal: "weak signal",
  reporting: "cadence",
};

/** The effect chips of a row: one per fault group, plus parked. */
export function conditionEffects(condition: Pick<ConditionSpec, "faults" | "park">): string[] {
  const effects: string[] = [];
  if (condition.park) effects.push("parked");
  for (const key of Object.keys(condition.faults ?? {}) as (keyof DeviceFaultProfile)[]) {
    effects.push(FAULT_GROUP_LABEL[key] ?? key);
  }
  return effects;
}

export interface TargetNames {
  vehicles?: ReadonlyMap<string, string>;
  fleets?: ReadonlyMap<string, string>;
}

const TYPE_PLURAL: Record<VehicleType, string> = {
  car: "cars",
  truck: "trucks",
  motorcycle: "motorcycles",
  ambulance: "ambulances",
  bus: "buses",
};

function listOrCount(ids: string[], names: ReadonlyMap<string, string> | undefined, noun: string) {
  if (ids.length <= 2) return ids.map((id) => names?.get(id) ?? id).join(", ");
  return `${ids.length} ${noun}`;
}

/** "All vehicles", "Unit 3, Unit 7", "fleet North + trucks · 30%". */
export function describeTarget(target: ConditionTarget, names: TargetNames = {}): string {
  const parts: string[] = [];
  if (target.all) parts.push("All vehicles");
  if (target.vehicleIds?.length) {
    parts.push(listOrCount(target.vehicleIds, names.vehicles, "vehicles"));
  }
  if (target.fleetIds?.length) {
    const fleets = listOrCount(target.fleetIds, names.fleets, "fleets");
    parts.push(target.fleetIds.length <= 2 ? `fleet ${fleets}` : fleets);
  }
  if (target.vehicleTypes?.length) {
    parts.push(target.vehicleTypes.map((t) => TYPE_PLURAL[t] ?? t).join(", "));
  }
  const base = parts.length > 0 ? parts.join(" + ") : "nothing";
  return target.fraction !== undefined && target.fraction < 1
    ? `${base} · ${Math.round(target.fraction * 100)}%`
    : base;
}

/**
 * Lays fault profiles on top of each other, group by group, later wins. The
 * same rule the simulator applies between conditions, used here to combine
 * several presets into one condition.
 */
export function mergeProfiles(profiles: DeviceFaultProfile[]): DeviceFaultProfile {
  const merged: DeviceFaultProfile = {};
  for (const profile of profiles) Object.assign(merged, profile);
  return merged;
}

// ─── Membership ─────────────────────────────────────────────────────
// Which vehicles a condition holds. The simulator does not publish this (a
// condition carries its selectors, not a member list), so it is resolved here
// with the simulator's own rules: the selectors are a union, and `fraction`
// keeps a share hashed from the fault seed, the condition's key and the
// vehicle id. The hash below is a byte-for-byte port of the simulator's
// `hashSeed` (FNV-1a mixed with the seed).
//
// It is exact for every selector, and for `fraction` as long as the seed has
// not changed since the condition started (the simulator captures it then;
// this reads the current one). Good enough for a badge; not a contract.

/** FNV-1a over `key`, mixed with `seed`. Port of the simulator's `hashSeed`. */
export function hashSeed(seed: number, key: string): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** JSON with object keys sorted, matching the simulator's `canonicalJson`. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : v
  );
}

/** Ids the simulator generates when a caller gives none. */
const GENERATED_ID = /^c\d+$/;

/**
 * What `fraction` hashes: the caller's id, or (for a generated id) the spec as
 * it was sent, which is the DTO without the fields the simulator added.
 */
export function conditionTargetKey(condition: ConditionDTO): string {
  if (!GENERATED_ID.test(condition.id)) return condition.id;
  const { id: _id, startsAt: _s, endsAt: _e, state: _st, ...spec } = condition;
  return canonicalJson(spec);
}

export interface VehicleFacts {
  id: string;
  type?: VehicleType;
  fleetId?: string;
}

/** True when `condition` selects the vehicle (ignoring time). */
export function conditionTargets(
  condition: ConditionDTO,
  vehicle: VehicleFacts,
  seed: number
): boolean {
  const target = condition.target;
  const matched =
    target.all === true ||
    (target.vehicleIds?.includes(vehicle.id) ?? false) ||
    (vehicle.fleetId !== undefined && (target.fleetIds?.includes(vehicle.fleetId) ?? false)) ||
    (vehicle.type !== undefined && (target.vehicleTypes?.includes(vehicle.type) ?? false));
  if (!matched) return false;
  if (target.fraction === undefined || target.fraction >= 1) return true;
  const h = hashSeed(seed, `${conditionTargetKey(condition)}|${vehicle.id}`);
  return h / 4294967296 < target.fraction;
}

/** How a vehicle is marked on the map: 0 none, 1 under a condition, 2 parked. */
export type VehicleMark = 0 | 1 | 2;
export const MARK_CONDITION = 1;
export const MARK_PARKED = 2;

/**
 * vehicleId -> mark, for vehicles held by at least one ACTIVE condition.
 * O(vehicles x conditions); App recomputes it on its throttled vehicle
 * snapshot and on condition changes, never per frame.
 */
export function resolveVehicleMarks(
  conditions: ConditionDTO[],
  vehicles: VehicleFacts[],
  seed: number,
  now: number
): Map<string, VehicleMark> {
  const marks = new Map<string, VehicleMark>();
  const active = conditions.filter((c) => conditionPhase(c, now) === "active");
  if (active.length === 0) return marks;
  for (const vehicle of vehicles) {
    let mark: VehicleMark = 0;
    for (const condition of active) {
      if (!conditionTargets(condition, vehicle, seed)) continue;
      // Parked outranks every other mark, so the first park ends the scan.
      if (condition.park) {
        mark = MARK_PARKED;
        break;
      }
      mark = MARK_CONDITION;
    }
    if (mark !== 0) marks.set(vehicle.id, mark);
  }
  return marks;
}

// ─── Authoring ──────────────────────────────────────────────────────

export type TargetMode = "all" | "vehicles" | "fleets" | "types";

export const VEHICLE_TYPES: VehicleType[] = ["car", "truck", "motorcycle", "ambulance", "bus"];

/** The create form's state, before it becomes a `ConditionSpec`. */
export interface ConditionDraft {
  targetMode: TargetMode;
  vehicleIds: string[];
  fleetIds: string[];
  vehicleTypes: VehicleType[];
  /** Share of the matched vehicles, 1-100. 100 sends no `fraction`. */
  sharePercent: number;
  /** Fault profiles to layer, in order (later wins per group). */
  profiles: DeviceFaultProfile[];
  park: boolean;
  /** Seconds; null or 0 starts now. */
  delaySeconds: number | null;
  /** Minutes; null runs until removed. */
  durationMinutes: number | null;
  label: string;
}

/**
 * Turns the form into the body of `POST /conditions`, or says what is missing
 * in the words the form uses. Mirrors the simulator's schema so a draft that
 * passes here does not 400.
 */
export function buildConditionSpec(draft: ConditionDraft): ConditionSpec | { error: string } {
  const target: ConditionTarget = {};
  switch (draft.targetMode) {
    case "all":
      target.all = true;
      break;
    case "vehicles":
      if (draft.vehicleIds.length === 0) return { error: "Pick at least one vehicle" };
      target.vehicleIds = draft.vehicleIds;
      break;
    case "fleets":
      if (draft.fleetIds.length === 0) return { error: "Pick at least one fleet" };
      target.fleetIds = draft.fleetIds;
      break;
    case "types":
      if (draft.vehicleTypes.length === 0) return { error: "Pick at least one vehicle type" };
      target.vehicleTypes = draft.vehicleTypes;
      break;
  }
  const share = Math.round(draft.sharePercent);
  if (!Number.isFinite(share) || share < 1 || share > 100) {
    return { error: "Share must be between 1 and 100%" };
  }
  if (share < 100) target.fraction = share / 100;

  const faults = mergeProfiles(draft.profiles);
  const hasFaults = Object.keys(faults).length > 0;
  if (!hasFaults && !draft.park) return { error: "Pick at least one effect" };

  const spec: ConditionSpec = { target };
  const label = draft.label.trim();
  if (label) spec.label = label.slice(0, 200);
  if (hasFaults) spec.faults = faults;
  if (draft.park) spec.park = {};
  if (draft.delaySeconds != null && draft.delaySeconds > 0) {
    spec.delayMs = Math.round(draft.delaySeconds * 1000);
  }
  if (draft.durationMinutes != null) {
    if (!(draft.durationMinutes > 0)) return { error: "Duration must be more than 0" };
    spec.durationMs = Math.max(1, Math.round(draft.durationMinutes * 60_000));
  }
  return spec;
}

/** Every live (not expired) condition that selects this vehicle, in list order. */
export function conditionsForVehicle(
  conditions: ConditionDTO[],
  vehicle: VehicleFacts,
  seed: number,
  now: number
): ConditionDTO[] {
  return conditions.filter(
    (c) => conditionPhase(c, now) !== "expired" && conditionTargets(c, vehicle, seed)
  );
}

/**
 * A condition that targets exactly this one vehicle by id, so ending it
 * affects nobody else. "Resume" on the vehicle card only offers those.
 */
export function isSoleVehicleCondition(condition: ConditionDTO, vehicleId: string): boolean {
  const t = condition.target;
  return (
    !t.all &&
    !t.fleetIds?.length &&
    !t.vehicleTypes?.length &&
    t.vehicleIds?.length === 1 &&
    t.vehicleIds[0] === vehicleId
  );
}

/** The next instant a condition changes phase on its own, or undefined. */
export function nextBoundary(conditions: ConditionDTO[], now: number): number | undefined {
  let next: number | undefined;
  for (const c of conditions) {
    for (const t of [c.startsAt, c.endsAt]) {
      if (t !== undefined && t > now && (next === undefined || t < next)) next = t;
    }
  }
  return next;
}
