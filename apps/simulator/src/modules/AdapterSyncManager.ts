import type { DataVehicle, Vehicle, VehicleDTO, VehicleType } from "../types";
import { config, type AppConfig } from "../utils/config";
import Adapter, { type SyncVehicle } from "./Adapter";
import { altitudeOf } from "../utils/serializer";
import { recordAdapterSync } from "../metrics";
import logger from "../utils/logger";

/** Consecutive-failure count at which a persistent-failure error is logged. */
const PERSISTENT_FAILURE_THRESHOLD = 5;

/** One update per vehicle, from the vehicle's true current state. */
export function buildSnapshotPayload(vehicles: Vehicle[]): SyncVehicle[] {
  return vehicles.map((v) => {
    const altitude = altitudeOf(v);
    return {
      id: v.id,
      name: v.name,
      type: v.type,
      latitude: v.position[0],
      longitude: v.position[1],
      speed: v.speed, // km/h
      heading: v.bearing, // degrees
      ...(altitude !== undefined ? { altitude } : {}),
      // Carry source-provided metadata opaquely back to the adapter/sinks.
      ...(v.sourceMetadata !== undefined ? { metadata: v.sourceMetadata } : {}),
    };
  });
}

/**
 * The simulated devices' own samples, in emission order. There may be several
 * (or zero) per vehicle, so this is not a snapshot: it is the device telemetry
 * stream, with the injected faults intact. The applied faults ride along under
 * `metadata.faults` so a downstream consumer can tell an injected fault from a
 * real one while testing against it.
 */
export function buildFaultedPayload(samples: VehicleDTO[], vehicles: Vehicle[]): SyncVehicle[] {
  const sourceMetadata = new Map<string, Record<string, unknown>>();
  for (const v of vehicles) {
    if (v.sourceMetadata !== undefined) sourceMetadata.set(v.id, v.sourceMetadata);
  }
  return samples.map((s) => {
    const source = sourceMetadata.get(s.id);
    // The simulated time of a sample is the dashboard's business: outside the
    // simulator there is one clock, and `timestamp` is on it.
    const { reportedAt: _reportedAt, ...faults } = s.faults ?? { active: [] };
    const metadata =
      source !== undefined || s.faults !== undefined
        ? { ...(source ?? {}), ...(s.faults !== undefined ? { faults } : {}) }
        : undefined;
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      latitude: s.position[0],
      longitude: s.position[1],
      speed: s.speed,
      heading: s.heading,
      ...(s.altitude !== undefined ? { altitude: s.altitude } : {}),
      ...(s.timestamp !== undefined ? { timestamp: s.timestamp } : {}),
      ...(metadata !== undefined ? { metadata } : {}),
    };
  });
}

/**
 * Manages adapter integration: fetching vehicles from external adapter
 * and syncing vehicle locations back to the adapter.
 */
export class AdapterSyncManager {
  private adapter = new Adapter();
  private syncTimer: NodeJS.Timeout | null = null;
  private syncSession = 0;
  private inFlightSync: Promise<void> | null = null;
  /**
   * Outcome of the most recently *settled* request to the adapter (a roster
   * fetch or a periodic sync), or `null` before the first one has completed. Read by health reporting to
   * answer "is the adapter currently reachable" without re-deriving it from
   * Prometheus counters.
   */
  private lastSyncResult: "success" | "failure" | null = null;

  constructor(private readonly settings: Pick<AppConfig, "adapterURL"> = config) {}

  /**
   * Whether adapter integration is configured (ADAPTER_URL set). Health
   * reporting gives this next to {@link isConnected}, so that no adapter at all
   * is not taken for one that is down.
   */
  isEnabled(): boolean {
    return !!this.settings.adapterURL;
  }

  /**
   * Best-effort adapter connectivity signal for /health:
   *  - not configured → false (there is nothing to be connected to)
   *  - configured, nothing asked of it yet → false (the roster fetch at startup is the first)
   *  - configured, most recent attempt succeeded → true
   *  - configured, most recent attempt failed → false
   */
  isConnected(): boolean {
    return this.isEnabled() && this.lastSyncResult === "success";
  }

  /** The adapter's roster. Whether it answered is what {@link isConnected} says next. */
  private async fetchRoster(): Promise<DataVehicle[]> {
    try {
      const vehicles = await this.adapter.get();
      this.lastSyncResult = "success";
      return vehicles;
    } catch (error) {
      this.lastSyncResult = "failure";
      throw error;
    }
  }

  /**
   * Fetches vehicles from the adapter and invokes the callback for each.
   * Must be called after construction when ADAPTER_URL is configured.
   */
  async initFromAdapter(
    addVehicle: (
      id: string,
      name: string,
      position?: [number, number],
      type?: VehicleType,
      metadata?: Record<string, unknown>
    ) => void,
    loadFallback: () => void,
    limit?: number
  ): Promise<void> {
    if (!this.settings.adapterURL) return;

    try {
      const adapterVehicles = await this.fetchRoster();
      if (adapterVehicles.length === 0) {
        logger.warn("Adapter returned no vehicles, falling back to default data");
        loadFallback();
        return;
      }
      // Cap to the requested count when a positive limit is given (e.g. the
      // headless generator subsetting the fleet); otherwise take the whole fleet.
      const selected =
        limit !== undefined && limit > 0 ? adapterVehicles.slice(0, limit) : adapterVehicles;
      selected.forEach((v) => {
        addVehicle(v.id, v.name, v.position, v.type, v.metadata);
      });
      logger.info(`Loaded ${selected.length} of ${adapterVehicles.length} vehicles from adapter`);
    } catch (error) {
      logger.error(`Failed to load vehicles from adapter: ${error}`);
      logger.warn("Falling back to default vehicle data");
      loadFallback();
    }
  }

  /**
   * Fetches vehicle definitions from the adapter (async) or returns null
   * to indicate that default data should be used.
   */
  async fetchAdapterVehicles(): Promise<DataVehicle[] | null> {
    if (!this.settings.adapterURL) return null;

    try {
      const adapterVehicles = await this.fetchRoster();
      if (adapterVehicles.length === 0) {
        logger.warn("Adapter returned no vehicles, falling back to default data");
        return null;
      }
      logger.info(`Loaded ${adapterVehicles.length} vehicles from adapter`);
      return adapterVehicles;
    } catch (error) {
      logger.error(`Failed to load vehicles from adapter: ${error}`);
      logger.warn("Falling back to default vehicle data");
      return null;
    }
  }

  /**
   * Starts periodic synchronization of vehicle locations to external adapter.
   *
   * Implemented as a self-scheduling timeout chain so that consecutive sync
   * failures back off exponentially (with jitter, capped at config.maxSyncBackoffMs)
   * instead of hammering an unhealthy adapter at the fixed cadence. The delay
   * resets to `intervalMs` on the first successful sync.
   *
   * @param getFaultedTelemetry - Optional device-fault egress. When it returns
   * an array, THAT is pushed: the simulated devices' own samples in emission
   * order, so duplicates and reordering reach the downstream sinks instead of
   * being coalesced into one position per vehicle. An empty array means every
   * device was silent this window (dead battery, withheld sample) and nothing
   * is pushed at all. Returning `null` — or omitting the callback — keeps the
   * original "snapshot of current true positions" behavior.
   */
  startLocationUpdates(
    intervalMs: number,
    getVehicles: () => IterableIterator<Vehicle>,
    getFaultedTelemetry?: () => VehicleDTO[] | null
  ): void {
    this.stopLocationUpdates();
    const session = this.syncSession;
    // Consecutive-failure counter scoped to this session so a stale sync
    // settling after a restart can't corrupt the new session's backoff state
    // (or log a spurious recovery for it).
    let failures = 0;

    const syncOnce = async (): Promise<void> => {
      const vehicles = Array.from(getVehicles());
      const faulted = getFaultedTelemetry?.() ?? null;
      // Every device silent this window: emitting nothing is the correct
      // behavior, not an error, so skip the push entirely.
      if (faulted !== null && faulted.length === 0) return;
      const payload =
        faulted !== null ? buildFaultedPayload(faulted, vehicles) : buildSnapshotPayload(vehicles);
      // The periodic sync runs outside any HTTP request, so generate a fresh
      // correlation id per push cycle and forward it as x-request-id so the
      // adapter can thread it into its telemetry envelope.
      const correlationId = crypto.randomUUID();
      const start = process.hrtime.bigint();
      try {
        await this.adapter.sync(
          {
            vehicles: payload,
            timestamp: Date.now(),
          },
          correlationId
        );
        recordAdapterSync("success", Number(process.hrtime.bigint() - start) / 1e9);
        this.lastSyncResult = "success";
      } catch (error) {
        recordAdapterSync("failure", Number(process.hrtime.bigint() - start) / 1e9);
        this.lastSyncResult = "failure";
        throw error;
      }
    };

    const scheduleNext = (delayMs: number): void => {
      if (session !== this.syncSession) return; // stopped or restarted meanwhile
      this.syncTimer = setTimeout(async () => {
        const sync = syncOnce();
        const tracked = sync.then(
          () => undefined,
          () => undefined
        );
        this.inFlightSync = tracked;
        try {
          await sync;
          if (failures > 0) {
            logger.info(`Adapter sync recovered after ${failures} consecutive failure(s)`);
          }
          failures = 0;
          scheduleNext(intervalMs);
        } catch (error) {
          failures++;
          logger.error(`Failed to sync vehicles to adapter: ${error}`);
          // Cap the exponential backoff at config.maxSyncBackoffMs. Using min() (not
          // max()) is essential: with max(), an intervalMs above the cap would
          // make the cap == intervalMs and silently defeat the 60s ceiling.
          const backoff = Math.min(intervalMs * 2 ** failures, config.maxSyncBackoffMs);
          const jitter = Math.floor(Math.random() * backoff * 0.1);
          if (failures === PERSISTENT_FAILURE_THRESHOLD) {
            logger.error(
              `Adapter sync failing persistently (${failures} consecutive failures); backing off up to ${config.maxSyncBackoffMs}ms between attempts`
            );
          }
          scheduleNext(backoff + jitter);
        } finally {
          // Identity guard: a stale session's sync settling after a restart
          // must not null out the NEW session's tracked promise, or a
          // shutdown drain() in that window would miss the in-flight push.
          if (this.inFlightSync === tracked) {
            this.inFlightSync = null;
          }
        }
      }, delayMs);
    };

    scheduleNext(intervalMs);
  }

  /**
   * Stops periodic synchronization of vehicle locations to external adapter.
   */
  stopLocationUpdates(): void {
    this.syncSession++;
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
  }

  /**
   * Waits (bounded) for an in-flight sync request to settle.
   * Used during graceful shutdown so the final position push isn't dropped.
   */
  async drain(timeoutMs: number): Promise<void> {
    if (!this.inFlightSync) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.inFlightSync,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      // Don't let the race timer keep the event loop alive after a fast settle.
      clearTimeout(timer);
    }
  }
}
