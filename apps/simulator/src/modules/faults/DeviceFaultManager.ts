import { EventEmitter } from "events";
import type {
  DeviceFaultConfig,
  DeviceFaultInfo,
  DeviceFaultKind,
  DeviceFaultProfile,
  DeviceFaultStatus,
  Position,
  VehicleDTO,
} from "../../types";
import { defaultRng, gaussianPair, hashSeed, mulberry32, type Rng } from "../../utils/rng";
import type { FaultConfigPatch } from "./schema";

/**
 * Device-level fault injection.
 *
 * The adapter's realism engine degrades telemetry at egress — it models the
 * TRANSPORT (correlated GPS noise, connectivity dropouts, jittered cadence).
 * This module models the DEVICE: a tracker whose GPS freezes, whose clock is
 * wrong, that retransmits, that reorders, that teleports, that runs out of
 * battery. Faults are therefore properties of a simulated device rather than
 * of the outbound pipe, and they are injected before the telemetry ever leaves
 * the simulator, so a consumer sees them on the WebSocket feed AND in the
 * adapter push. The two layers compose; neither replaces the other.
 *
 * Cardinal rule: with no profile configured (the default), {@link report}
 * returns the DTO it was handed, untouched, and no `timestamp`/`faults` fields
 * appear on the wire. The fault layer is invisible until it is armed.
 *
 * Determinism: each device draws from its OWN `mulberry32` stream, seeded from
 * `(seed, vehicleId)`. That is what makes a fault reproducible under a fixed
 * seed regardless of how many other vehicles exist or in what order they tick.
 * With no seed the streams are `Math.random` and nothing is reproducible.
 *
 * Layering: a vehicle's effective profile is its base profile (its own
 * override, else the fleet-wide default; only while `enabled`) with the
 * active condition layers from a {@link FaultLayerSource} applied on top,
 * group by group. Conditions are an explicit operator action, so they arm the
 * layer on their own: they do not wait for `enabled`.
 */

/** Metres per degree of latitude (spherical approximation). */
const METERS_PER_DEG_LAT = 111_320;

/**
 * Hard cap on faulted samples awaiting an adapter push. The queue exists so
 * stream-shaped faults (duplicates, reordering) survive to the adapter instead
 * of being coalesced into one position per vehicle; it is bounded drop-oldest
 * so a run with no adapter attached cannot grow it without limit. Every device
 * reports on the same game tick, so drop-oldest is uniform across devices.
 */
const MAX_TELEMETRY_QUEUE = 10_000;

/** Default cap on samples buffered by store-and-forward, per device. */
const DEFAULT_MAX_BUFFERED = 500;

/**
 * A device reports on every tick while a profile governs it. One not asked for
 * this long had none in between, so what it sent before is not its last fix.
 */
const FORGET_FIX_AFTER_MS = 60_000;

const NO_LAYERS: readonly DeviceFaultProfile[] = [];

/**
 * Extra fault layers per vehicle (the condition layer). Lowest priority first;
 * each group in a later layer replaces the same group from earlier ones.
 */
export interface FaultLayerSource {
  /** True while the source might return a layer for some vehicle. Hot path: keep it cheap. */
  hasAny(): boolean;
  faultLayers(vehicleId: string, now: number): readonly DeviceFaultProfile[];
}

export const FAULT_KINDS: readonly DeviceFaultKind[] = [
  "frozen_gps",
  "clock_skew",
  "duplicate",
  "out_of_order",
  "battery_dead",
  "teleport",
  "gps_drift",
  "signal_loss",
] as const;

/** Live per-device state. Rebuilt from scratch on reset or a seed change. */
interface DeviceState {
  /** This device's own stream, so faults don't depend on fleet iteration order. */
  rng: Rng;
  /** First-seen time: the origin for battery drain and clock drift. */
  bornAt: number;
  /** Wall-clock end of the current frozen-GPS window; 0 = not frozen. */
  frozenUntil: number;
  frozenFix: Pick<VehicleDTO, "position" | "altitude" | "speed" | "heading" | "standing"> | null;
  /** Wall-clock end of the current teleport window; 0 = not teleporting. */
  teleportUntil: number;
  teleportOffset: { dLat: number; dLon: number } | null;
  /** Sample withheld by the out-of-order fault, and when it may be released. */
  held: { sample: VehicleDTO; releaseAt: number } | null;
  batteryPercent: number;
  dead: boolean;
  /**
   * A condition's battery group the drain is measured against, and when it
   * started. A battery armed by a condition drains from its own start; the
   * base profile's battery always drains from `bornAt`. Null while the base
   * battery (or none) governs.
   */
  batteryRef: DeviceFaultProfile["battery"] | null;
  batteryOrigin: number;
  /** Last shaped sample — the device's "current" fix for polling readers. */
  lastSample: VehicleDTO | null;
  /** Correlated GPS error state (metres east/north) and when it was last stepped. */
  drift: { east: number; north: number; at: number } | null;
  /** Samples lost on the uplink and kept for store-and-forward, oldest first. */
  backlog: VehicleDTO[];
  /** Whether the most recent report was lost on the uplink. */
  lost: boolean;
  /** Last sample that actually got through, for polling readers while lost. */
  lastDelivered: VehicleDTO | null;
  /**
   * The fix the device held when its current outage began. Polling readers
   * see it while nothing has got through yet, so a device that has never
   * delivered a sample does not leak its true position.
   */
  outageFix: VehicleDTO | null;
  /** Earliest time the device reports again under a `reporting` cadence. */
  nextReportAt: number;
  /** When the device was last asked for a report under a profile. */
  askedAt: number;
  /** Whether nothing gets out any more, and whether {@link DeviceFaultManager.takeSilence} has said so. */
  silence: "none" | "due" | "told";
}

export interface DeviceFaultManagerOptions {
  enabled?: boolean;
  seed?: number;
  default?: DeviceFaultProfile;
  vehicles?: Record<string, DeviceFaultProfile>;
  layers?: FaultLayerSource;
  /**
   * Turns the report time into the timestamp the device puts on its fix.
   * Default: the same. A live server stamps real time, because the consumers
   * of its telemetry compare it with theirs.
   */
  stampTime?: (now: number) => number;
}

/** FNV-1a over the vehicle id, mixed with the configured seed. */
function deviceSeed(seed: number, vehicleId: string): number {
  return hashSeed(seed, vehicleId);
}

/** Converts a metric offset at `latitude` into a lat/lon delta. */
function metersToOffset(
  distanceM: number,
  bearingRad: number,
  latitude: number
): { dLat: number; dLon: number } {
  const north = Math.cos(bearingRad) * distanceM;
  const east = Math.sin(bearingRad) * distanceM;
  const cosLat = Math.max(Math.cos((latitude * Math.PI) / 180), 0.01);
  return { dLat: north / METERS_PER_DEG_LAT, dLon: east / (METERS_PER_DEG_LAT * cosLat) };
}

/** Copy of `sample` with one more fault kind recorded on it. */
function withFault(sample: VehicleDTO, kind: DeviceFaultKind): VehicleDTO {
  const faults: DeviceFaultInfo = {
    ...(sample.faults ?? { active: [] }),
    active: [...(sample.faults?.active ?? []), kind],
  };
  return { ...sample, faults };
}

function zeroCounts(): Record<DeviceFaultKind, number> {
  return {
    frozen_gps: 0,
    clock_skew: 0,
    duplicate: 0,
    out_of_order: 0,
    battery_dead: 0,
    teleport: 0,
    gps_drift: 0,
    signal_loss: 0,
  };
}

/** `base` with each group of every layer applied on top, in order. */
function layerProfiles(
  base: DeviceFaultProfile | undefined,
  layers: readonly DeviceFaultProfile[]
): DeviceFaultProfile | undefined {
  if (layers.length === 0) return base;
  const merged: Record<string, unknown> = { ...(base ?? {}) };
  for (const layer of layers) {
    for (const [group, value] of Object.entries(layer)) {
      if (value !== undefined) merged[group] = value;
    }
  }
  return merged as DeviceFaultProfile;
}

/**
 * Injects per-vehicle device faults into outgoing telemetry.
 *
 * Emits: `faults:config` (the whole {@link DeviceFaultConfig}) whenever the
 * configuration changes, so the UI can follow a runtime edit over WebSocket.
 */
export class DeviceFaultManager extends EventEmitter {
  private enabled: boolean;
  private seed: number | undefined;
  private defaultProfile: DeviceFaultProfile | undefined;
  private profiles = new Map<string, DeviceFaultProfile>();
  private devices = new Map<string, DeviceState>();
  private queue: VehicleDTO[] = [];
  private counts = zeroCounts();
  /** Samples dropped from the egress queue on overflow, for status reporting. */
  private droppedFromQueue = 0;
  private layers: FaultLayerSource | undefined;
  /**
   * Devices that are out of touch: the last report was lost, samples are
   * buffered for store-and-forward, or the battery is dead. While any exist the
   * layer stays armed, so the next report of each delivers what it owes even
   * after the condition that silenced it has ended.
   */
  private uplinkDown = new Set<string>();
  private readonly stampTime: (now: number) => number;

  constructor(options: DeviceFaultManagerOptions = {}) {
    super();
    this.enabled = options.enabled ?? false;
    this.seed = options.seed;
    this.defaultProfile = options.default;
    for (const [id, profile] of Object.entries(options.vehicles ?? {})) {
      this.profiles.set(id, profile);
    }
    this.layers = options.layers;
    this.stampTime = options.stampTime ?? ((now) => now);
  }

  /** Installs (or removes) the condition layer source. */
  setLayerSource(layers: FaultLayerSource | undefined): void {
    this.layers = layers;
  }

  // ─── Queries ──────────────────────────────────────────────────────

  /**
   * True when fault injection is enabled AND at least one profile exists, or a
   * condition layer exists, or a device still owes samples from an outage.
   * Callers use this to skip the fault path entirely, keeping the unfaulted
   * hot path exactly what it was before this module existed.
   */
  isActive(): boolean {
    return (
      (this.enabled && (this.defaultProfile !== undefined || this.profiles.size > 0)) ||
      (this.layers?.hasAny() ?? false) ||
      this.uplinkDown.size > 0
    );
  }

  /** True while faulted samples wait for the next adapter push. */
  hasQueued(): boolean {
    return this.queue.length > 0;
  }

  /** Whether a device has reported at least once (has live fault state). */
  hasDevice(vehicleId: string): boolean {
    return this.devices.has(vehicleId);
  }

  /** Whether a vehicle has any effective profile (base or condition layer) at `now`. */
  hasProfile(vehicleId: string, now: number): boolean {
    return this.profileFor(vehicleId, now) !== undefined;
  }

  getConfig(): DeviceFaultConfig {
    return {
      enabled: this.enabled,
      ...(this.seed !== undefined ? { seed: this.seed } : {}),
      ...(this.defaultProfile !== undefined ? { default: this.defaultProfile } : {}),
      vehicles: Object.fromEntries(this.profiles),
    };
  }

  getStatus(): DeviceFaultStatus {
    let frozen = 0;
    let teleporting = 0;
    let dead = 0;
    let held = 0;
    let buffered = 0;
    let signalLost = 0;
    for (const device of this.devices.values()) {
      if (device.dead) dead++;
      if (device.frozenFix) frozen++;
      if (device.teleportOffset) teleporting++;
      if (device.held) held++;
      buffered += device.backlog.length;
      if (device.lost) signalLost++;
    }
    return {
      enabled: this.enabled,
      devices: this.devices.size,
      frozen,
      teleporting,
      dead,
      held,
      queued: this.queue.length,
      buffered,
      signalLost,
      counts: { ...this.counts },
    };
  }

  /**
   * Profile governing a vehicle: its override, else the fleet-wide default
   * (while enabled), with the active condition layers on top.
   */
  private profileFor(vehicleId: string, now: number): DeviceFaultProfile | undefined {
    const layers = this.layers?.hasAny() ? this.layers.faultLayers(vehicleId, now) : NO_LAYERS;
    return layerProfiles(this.baseProfileFor(vehicleId), layers);
  }

  /** The vehicle's own override, else the fleet-wide default; none while disabled. */
  private baseProfileFor(vehicleId: string): DeviceFaultProfile | undefined {
    return this.enabled ? (this.profiles.get(vehicleId) ?? this.defaultProfile) : undefined;
  }

  // ─── Configuration ────────────────────────────────────────────────

  /**
   * Applies a validated partial configuration and returns the resolved config.
   *
   * Toggling `enabled` or changing `seed` discards all per-device state: a
   * re-enable that resumed a half-drained battery, or a reseed that kept the
   * old RNG streams, would break the reproducibility guarantee this module
   * exists to provide.
   */
  configure(patch: FaultConfigPatch): DeviceFaultConfig {
    let stateInvalidated = false;

    if (patch.enabled !== undefined && patch.enabled !== this.enabled) {
      this.enabled = patch.enabled;
      stateInvalidated = true;
    }
    if (patch.seed !== undefined && patch.seed !== this.seed) {
      this.seed = patch.seed;
      stateInvalidated = true;
    }
    if (patch.default !== undefined) {
      this.defaultProfile = patch.default ?? undefined;
    }
    if (patch.vehicles !== undefined) {
      for (const [id, profile] of Object.entries(patch.vehicles)) {
        this.profiles.set(id, profile);
      }
    }

    if (stateInvalidated) this.resetDevices();
    return this.publishConfig();
  }

  setVehicleProfile(vehicleId: string, profile: DeviceFaultProfile): DeviceFaultConfig {
    this.profiles.set(vehicleId, profile);
    // Drop this device's latched state so the new profile starts from a clean
    // device rather than inheriting a frozen window from the old one.
    this.forgetDevice(vehicleId);
    return this.publishConfig();
  }

  /** Removes a per-vehicle override. Returns false when there was none. */
  clearVehicleProfile(vehicleId: string): boolean {
    if (!this.profiles.delete(vehicleId)) return false;
    this.forgetDevice(vehicleId);
    this.publishConfig();
    return true;
  }

  private publishConfig(): DeviceFaultConfig {
    const config = this.getConfig();
    this.emit("faults:config", config);
    return config;
  }

  // ─── Reset ────────────────────────────────────────────────────────

  /** Clears all device state and counters. Configuration is preserved. */
  reset(): void {
    this.resetDevices();
    this.counts = zeroCounts();
    this.droppedFromQueue = 0;
  }

  private resetDevices(): void {
    this.devices.clear();
    this.uplinkDown.clear();
    this.queue = [];
  }

  private forgetDevice(vehicleId: string): void {
    this.devices.delete(vehicleId);
    this.uplinkDown.delete(vehicleId);
  }

  /**
   * Drops the position-shaped state a device latched (a frozen fix, a teleport
   * offset, a withheld sample), e.g. because the vehicle was relocated and
   * that state describes where it used to be. Battery, clock and uplink state
   * carry on: moving the vehicle does not recharge or reconnect the device.
   */
  forgetPosition(vehicleId: string): void {
    const device = this.devices.get(vehicleId);
    if (!device) return;
    device.frozenUntil = 0;
    device.frozenFix = null;
    device.teleportUntil = 0;
    device.teleportOffset = null;
    device.held = null;
  }

  // ─── Telemetry ────────────────────────────────────────────────────

  /**
   * Shapes one device report. Returns the samples the device actually emits:
   * usually one, none when the device is silent (dead battery, a sample lost
   * on the uplink or withheld by the out-of-order fault, or a report skipped by
   * its own reporting cadence), several when it duplicates, releases a withheld
   * sample after a newer one, or flushes a store-and-forward backlog.
   *
   * The returned samples are also queued for the next adapter push, so the
   * stream-shaped faults survive to the downstream sinks rather than being
   * coalesced into one position per vehicle.
   */
  report(dto: VehicleDTO, now: number): VehicleDTO[] {
    const profile = this.profileFor(dto.id, now);
    if (!profile) {
      // A condition that buffered samples has ended: the uplink is back, so
      // deliver the backlog ahead of the fresh sample.
      const stale = this.devices.get(dto.id);
      if (stale) {
        stale.lost = false;
        stale.outageFix = null;
        stale.silence = "none";
        // What it sends from here on is not recorded.
        stale.lastDelivered = null;
        stale.lastSample = null;
        this.uplinkDown.delete(dto.id);
        if (stale.backlog.length > 0) {
          const out = [...stale.backlog, dto];
          stale.backlog = [];
          this.enqueue(out);
          return out;
        }
      }
      return [dto];
    }

    const device = this.device(dto.id, now);
    if (now - device.askedAt > FORGET_FIX_AFTER_MS) device.lastDelivered = null;
    device.askedAt = now;

    // ── Reporting cadence: the device only reports when its period is up ──
    if (profile.reporting) {
      if (now < device.nextReportAt) return [];
      const jitterMs = profile.reporting.jitterMs ?? 0;
      const jitter = jitterMs > 0 ? (device.rng.next() * 2 - 1) * jitterMs : 0;
      device.nextReportAt = now + Math.max(1, profile.reporting.periodMs + jitter);
    }

    const base = this.baseProfileFor(dto.id);
    const sample = this.shape(dto, device, profile, now, true, base?.battery);
    if (sample === null) {
      // A battery that is flat from the start has no last report: the fix the
      // device held then stands in for it.
      if (!device.lastSample || device.batteryOrigin === now) {
        device.lastSample = {
          ...dto,
          timestamp: this.stampTime(now),
          faults: { active: [], reportedAt: now },
        };
      }
      this.uplinkDown.add(dto.id);
      if (device.silence === "none") device.silence = "due";
      return [];
    }
    device.lastSample = sample;

    // ── Signal: the sample may not get through the uplink ──
    if (profile.signal && device.rng.next() < profile.signal.lossProbability) {
      this.counts.signal_loss++;
      if (!device.lost) device.outageFix = sample;
      device.lost = true;
      this.uplinkDown.add(dto.id);
      // A weak uplink lets the next sample through; this one lets none.
      if (profile.signal.lossProbability >= 1 && device.silence === "none") device.silence = "due";
      if (profile.signal.storeAndForward) {
        device.backlog.push(withFault(sample, "signal_loss"));
        const overflow =
          device.backlog.length - (profile.signal.maxBuffered ?? DEFAULT_MAX_BUFFERED);
        if (overflow > 0) device.backlog.splice(0, overflow);
      }
      return [];
    }
    device.lost = false;
    device.outageFix = null;
    device.silence = "none";
    this.uplinkDown.delete(dto.id);
    // Back-dated samples from the outage go out first, oldest first.
    const out: VehicleDTO[] = device.backlog;
    device.backlog = [];
    const fresh = out.length;

    // ── Out-of-order: withhold this sample so a newer one overtakes it ──
    if (profile.outOfOrder) {
      if (device.held && now >= device.held.releaseAt) {
        // Newer sample first, then the older withheld one: the stream is now
        // genuinely out of order by timestamp, which is the point.
        out.push(sample, device.held.sample);
        device.held = null;
      } else if (!device.held && device.rng.next() < profile.outOfOrder.probability) {
        device.held = {
          sample: withFault(sample, "out_of_order"),
          releaseAt: now + profile.outOfOrder.holdMs,
        };
        this.counts.out_of_order++;
      } else {
        out.push(sample);
      }
    } else {
      out.push(sample);
    }

    // ── Duplicate: the device retransmits what it just sent ──
    // Only when the fresh sample actually went out; there is nothing to
    // retransmit in the tick where it was withheld.
    if (
      profile.duplicate &&
      out[fresh] === sample &&
      device.rng.next() < profile.duplicate.probability
    ) {
      const copies = 1 + Math.floor(device.rng.next() * profile.duplicate.maxCopies);
      for (let i = 0; i < copies; i++) out.push(withFault(sample, "duplicate"));
      this.counts.duplicate++;
    }

    if (out[fresh] === sample) device.lastDelivered = sample;
    this.enqueue(out);
    return out;
  }

  /**
   * The device's currently-reported fix, WITHOUT advancing any fault state.
   *
   * Used by the pollable surfaces (`GET /vehicles`, out-of-band `update`
   * frames such as a fleet reassignment) so a frozen device does not appear to
   * un-freeze whenever something other than the game loop reads it. Draws no
   * random numbers, so it cannot perturb reproducibility.
   */
  view(dto: VehicleDTO, now: number): VehicleDTO {
    const profile = this.profileFor(dto.id, now);
    if (!profile) return dto;
    const device = this.devices.get(dto.id);
    // Nothing reported yet: there is no device state to project.
    if (!device) return dto;

    // Uplink down: a reader only knows the last fix that got through, or, when
    // none ever did, the fix the device held as the outage began.
    const known = device.lastDelivered ?? device.outageFix;
    if (device.lost && known) return withFault(known, "signal_loss");

    const sample = this.shape(
      dto,
      device,
      profile,
      now,
      false,
      this.baseProfileFor(dto.id)?.battery
    );
    if (sample !== null) return sample;
    // Dead device: show the last fix it managed to send, flagged as dead, so a
    // reader sees a stale position rather than a live one.
    const last = device.lastSample ?? dto;
    return withFault(
      { ...last, faults: { ...(last.faults ?? { active: [] }), battery: 0 } },
      "battery_dead"
    );
  }

  /**
   * What watchers are told, once, when a device stops reporting altogether: its
   * last fix, marked as such. Nobody can tell a silent device from a vehicle
   * that stands still otherwise. This is not a report of the device, so it is
   * not queued for the adapter, whose consumers have to notice the silence.
   */
  takeSilence(dto: VehicleDTO, now: number): VehicleDTO | undefined {
    const device = this.devices.get(dto.id);
    if (device?.silence !== "due") return undefined;
    device.silence = "told";
    return this.view(dto, now);
  }

  /** Takes every queued faulted sample, in emission order, and clears the queue. */
  drainTelemetry(): VehicleDTO[] {
    if (this.queue.length === 0) return [];
    const drained = this.queue;
    this.queue = [];
    return drained;
  }

  private enqueue(samples: VehicleDTO[]): void {
    if (samples.length === 0) return;
    this.queue.push(...samples);
    const overflow = this.queue.length - MAX_TELEMETRY_QUEUE;
    if (overflow > 0) {
      // Drop-oldest: for position telemetry the newest fix supersedes stale ones.
      this.queue.splice(0, overflow);
      this.droppedFromQueue += overflow;
    }
  }

  /** Number of samples dropped from the egress queue on overflow. */
  getDroppedCount(): number {
    return this.droppedFromQueue;
  }

  private device(vehicleId: string, now: number): DeviceState {
    let device = this.devices.get(vehicleId);
    if (device) return device;
    device = {
      rng: this.seed === undefined ? defaultRng : mulberry32(deviceSeed(this.seed, vehicleId)),
      bornAt: now,
      frozenUntil: 0,
      frozenFix: null,
      teleportUntil: 0,
      teleportOffset: null,
      held: null,
      batteryPercent: 100,
      dead: false,
      batteryRef: null,
      batteryOrigin: now,
      lastSample: null,
      drift: null,
      backlog: [],
      lost: false,
      lastDelivered: null,
      outageFix: null,
      nextReportAt: 0,
      askedAt: now,
      silence: "none",
    };
    this.devices.set(vehicleId, device);
    return device;
  }

  /**
   * Applies the position/time faults to one report.
   *
   * With `advance` true this is the device reporting: fault windows may open
   * and RNG is drawn. With `advance` false it only projects state that is
   * already latched, which is what {@link view} needs. Returns `null` when the
   * device is silent (dead battery). `baseBattery` is the base profile's
   * battery group, which drains from the instant the device was first seen.
   */
  private shape(
    dto: VehicleDTO,
    device: DeviceState,
    profile: DeviceFaultProfile,
    now: number,
    advance: boolean,
    baseBattery?: DeviceFaultProfile["battery"]
  ): VehicleDTO | null {
    const active: DeviceFaultKind[] = [];

    // ── Battery: a dead device emits nothing at all ──
    let battery: number | undefined;
    if (profile.battery) {
      let origin: number;
      if (sameBattery(profile.battery, baseBattery)) {
        // The base battery drains from first sight, whatever conditions came
        // and went, and however often its config object was replaced.
        device.batteryRef = null;
        origin = device.bornAt;
      } else {
        // A condition's battery (e.g. a low-battery condition that just
        // started) drains from when it took over. Compared by value, so an
        // unrelated config edit does not recharge it.
        if (!sameBattery(profile.battery, device.batteryRef ?? undefined)) {
          device.batteryRef = profile.battery;
          device.batteryOrigin = now;
        }
        origin = device.batteryOrigin;
      }
      const hours = Math.max(0, now - origin) / 3_600_000;
      battery = Math.max(
        0,
        profile.battery.initialPercent - profile.battery.drainPercentPerHour * hours
      );
      device.batteryPercent = battery;
      if (battery <= profile.battery.dieAtPercent) {
        if (advance && !device.dead) {
          device.dead = true;
          this.counts.battery_dead++;
        }
        return null;
      }
      device.dead = false;
    } else {
      device.batteryRef = null;
      device.batteryPercent = 100;
      device.dead = false;
    }

    let position: Position = dto.position;
    let altitude = dto.altitude;
    let speed = dto.speed;
    let heading = dto.heading;
    let standing = dto.standing;

    // ── GPS drift: correlated error around the truth ──
    // Applied first, so a frozen window latches the drifted fix the device
    // actually reported; a replayed frozen fix then overrides it below.
    if (profile.gpsDrift && profile.gpsDrift.sigmaMeters > 0) {
      if (advance) this.stepDrift(device, profile.gpsDrift, now);
      if (device.drift) {
        const offset = eastNorthToOffset(device.drift.east, device.drift.north, position[0]);
        position = [position[0] + offset.dLat, position[1] + offset.dLon];
        active.push("gps_drift");
      }
    } else if (advance) {
      device.drift = null;
    }

    // ── Frozen GPS: the device replays its latched fix ──
    if (profile.frozenGps) {
      if (now < device.frozenUntil && device.frozenFix) {
        position = device.frozenFix.position;
        altitude = device.frozenFix.altitude;
        speed = device.frozenFix.speed;
        heading = device.frozenFix.heading;
        standing = device.frozenFix.standing;
        // The latched fix is replayed exactly: no fresh drift on top of it.
        const drifted = active.indexOf("gps_drift");
        if (drifted !== -1) active.splice(drifted, 1);
        active.push("frozen_gps");
      } else if (advance) {
        device.frozenUntil = 0;
        device.frozenFix = null;
        if (device.rng.next() < profile.frozenGps.probability) {
          const { minDurationMs, maxDurationMs } = profile.frozenGps;
          const duration = minDurationMs + device.rng.next() * (maxDurationMs - minDurationMs);
          device.frozenUntil = now + duration;
          device.frozenFix = { position, altitude, speed, heading, standing };
          active.push("frozen_gps");
          this.counts.frozen_gps++;
        }
      }
    }

    // ── Teleport / spoofing: the fix jumps somewhere it cannot be ──
    if (profile.teleport) {
      if (now < device.teleportUntil && device.teleportOffset) {
        position = [
          position[0] + device.teleportOffset.dLat,
          position[1] + device.teleportOffset.dLon,
        ];
        active.push("teleport");
      } else if (advance) {
        device.teleportUntil = 0;
        device.teleportOffset = null;
        if (device.rng.next() < profile.teleport.probability) {
          const bearing = device.rng.next() * 2 * Math.PI;
          const distance = device.rng.next() * profile.teleport.radiusMeters;
          const offset = metersToOffset(distance, bearing, position[0]);
          device.teleportOffset = offset;
          // holdMs 0 leaves `teleportUntil === now`, so the jump lasts exactly
          // this one sample — a glitch rather than a spoofing session.
          device.teleportUntil = now + profile.teleport.holdMs;
          position = [position[0] + offset.dLat, position[1] + offset.dLon];
          active.push("teleport");
          this.counts.teleport++;
        }
      }
    }

    // ── Clock skew: the device stamps its fix with the wrong time ──
    let timestamp = this.stampTime(now);
    let skewMs: number | undefined;
    if (profile.clockSkew) {
      const minutes = Math.max(0, now - device.bornAt) / 60_000;
      const skew = profile.clockSkew.offsetMs + (profile.clockSkew.driftMsPerMinute ?? 0) * minutes;
      if (skew !== 0) {
        skewMs = Math.round(skew);
        timestamp += skewMs;
        active.push("clock_skew");
        if (advance) this.counts.clock_skew++;
      }
    }

    const faults: DeviceFaultInfo = {
      active,
      ...(battery !== undefined ? { battery: Math.round(battery * 10) / 10 } : {}),
      ...(skewMs !== undefined ? { skewMs } : {}),
      reportedAt: now,
    };

    // It is drawn where it says it is, not in the lane it is really in.
    const { laneOffset: _laneOffset, standing: _standing, ...reported } = dto;
    return {
      ...reported,
      position,
      speed,
      heading,
      ...(altitude !== undefined && { altitude }),
      ...(standing && { standing }),
      timestamp,
      faults,
    };
  }

  /**
   * Advances the first-order Gauss-Markov error by the time since its last
   * step. The first step draws from the steady state, so a drift that starts
   * mid-run is already at its full spread rather than growing in from zero.
   */
  private stepDrift(
    device: DeviceState,
    drift: NonNullable<DeviceFaultProfile["gpsDrift"]>,
    now: number
  ): void {
    const prev = device.drift;
    const dtS = prev ? Math.max(0, now - prev.at) / 1000 : Number.POSITIVE_INFINITY;
    const alpha =
      drift.tauSeconds > 0 && Number.isFinite(dtS) ? Math.exp(-dtS / drift.tauSeconds) : 0;
    const noise = drift.sigmaMeters * Math.sqrt(Math.max(0, 1 - alpha * alpha));
    const [gEast, gNorth] = gaussianPair(device.rng);
    if (!prev) this.counts.gps_drift++;
    device.drift = {
      east: alpha * (prev?.east ?? 0) + noise * gEast,
      north: alpha * (prev?.north ?? 0) + noise * gNorth,
      at: now,
    };
  }
}

/** Whether two battery groups describe the same battery. */
function sameBattery(
  a: DeviceFaultProfile["battery"] | undefined,
  b: DeviceFaultProfile["battery"] | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.initialPercent === b.initialPercent &&
    a.drainPercentPerHour === b.drainPercentPerHour &&
    a.dieAtPercent === b.dieAtPercent
  );
}

/** Converts an east/north metric offset at `latitude` into a lat/lon delta. */
function eastNorthToOffset(
  east: number,
  north: number,
  latitude: number
): { dLat: number; dLon: number } {
  const cosLat = Math.max(Math.cos((latitude * Math.PI) / 180), 0.01);
  return { dLat: north / METERS_PER_DEG_LAT, dLon: east / (METERS_PER_DEG_LAT * cosLat) };
}
