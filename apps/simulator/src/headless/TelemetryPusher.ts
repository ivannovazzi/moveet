import { httpFetch } from "@moveet/server-kit";
import type { SyncVehicle } from "../modules/Adapter";
import { buildFaultedPayload, buildSnapshotPayload } from "../modules/AdapterSyncManager";
import { config } from "../utils/config";
import type { ScenarioRunModules, ScenarioRunObserver } from "./ScenarioRunner";

export interface TelemetryPusherOptions {
  /** Adapter base URL; samples go to `<url>/sync`, as they do in a live run. */
  url?: string;
  /** Simulated seconds per wall-clock second: 1 is real time, 0 runs flat out. */
  pace: number;
  timeoutMs?: number;
}

export interface TelemetryStats {
  url: string;
  pushes: number;
  failedPushes: number;
  /** Vehicle samples in the pushes that were accepted. */
  samples: number;
  lastError?: string;
}

/**
 * Paces a headless run against the wall clock and pushes every step's fleet
 * telemetry to an adapter, so the system behind it sees the scenario as live
 * traffic.
 *
 * Samples carry simulated fix times anchored at the wall-clock start of the run:
 * at pace 1 they read as "now", and at any other pace the gaps between them are
 * still the simulated ones.
 */
export class TelemetryPusher implements ScenarioRunObserver {
  readonly stats: TelemetryStats | undefined;
  private vehicleManager: ScenarioRunModules["vehicleManager"] | undefined;
  private wallStart = 0;
  private clockStart = 0;

  constructor(private readonly options: TelemetryPusherOptions) {
    if (options.url) this.stats = { url: options.url, pushes: 0, failedPushes: 0, samples: 0 };
  }

  async onStart({ vehicleManager }: ScenarioRunModules): Promise<void> {
    this.vehicleManager = vehicleManager;
    this.clockStart = vehicleManager.clock.now();
    this.wallStart = Date.now();
    await this.push(0);
    // The first push may be slow (cold connection); the timeline starts after it.
    this.wallStart = Date.now();
  }

  async onStep(simMs: number): Promise<void> {
    if (this.options.pace > 0) {
      const wait = this.wallStart + simMs / this.options.pace - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    await this.push(simMs);
  }

  /** The devices' own samples while faults are armed, else true positions, like the live sync. */
  private payload(simMs: number): SyncVehicle[] {
    const manager = this.vehicleManager!;
    const { faults } = manager;
    const vehicles = [...manager.registry.getAll().values()];
    const fixTime = this.wallStart + simMs;

    if (!faults.isActive() && !faults.hasQueued()) {
      return buildSnapshotPayload(vehicles).map((v) => ({ ...v, timestamp: fixTime }));
    }
    // The live game loop is what makes devices report; a headless step does not.
    const now = manager.clock.now();
    const fleet = manager.getTrueVehicles();
    for (const vehicle of fleet) faults.report(vehicle, now);
    const queued = faults.drainTelemetry();
    const covered = new Set(queued.map((s) => s.id));
    const unfaulted = fleet.filter((v) => !covered.has(v.id) && !faults.hasProfile(v.id, now));
    const all = [...queued, ...unfaulted];
    const toWall = this.wallStart - this.clockStart;
    return buildFaultedPayload(all, vehicles).map((v) => ({
      ...v,
      timestamp: v.timestamp === undefined ? fixTime : v.timestamp + toWall,
    }));
  }

  private async push(simMs: number): Promise<void> {
    if (!this.stats) return;
    const vehicles = this.payload(simMs);
    // No fleet yet, or every device is silent.
    if (vehicles.length === 0) return;
    this.stats.pushes++;
    try {
      const response = await httpFetch(
        `${this.stats.url}/sync`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(config.adapterApiToken
              ? { Authorization: `Bearer ${config.adapterApiToken}` }
              : {}),
          },
          body: JSON.stringify({ vehicles, timestamp: this.wallStart + simMs }),
        },
        { timeoutMs: this.options.timeoutMs ?? 5000 }
      );
      const result = (await response.json().catch(() => ({}))) as { status?: unknown };
      // The adapter answers 200 when only some of its sinks took the batch.
      if (result.status === "partial") throw new Error("a sink rejected the batch (partial)");
      this.stats.samples += vehicles.length;
    } catch (error) {
      this.stats.failedPushes++;
      this.stats.lastError = error instanceof Error ? error.message : String(error);
      // Nothing ever got through: a wrong URL, not a finding about the run.
      if (this.stats.pushes === 1) {
        throw new Error(
          `Adapter ${this.stats.url} did not accept telemetry: ${this.stats.lastError}`
        );
      }
    }
  }
}
