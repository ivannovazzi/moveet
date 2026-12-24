import type { ExportVehicle, VehicleUpdate, Fleet } from "../types";
import type {
  DataSource,
  DataSink,
  ConfigField,
  PluginConfig,
  AdapterConfig,
  AdapterStatus,
  IngestResult,
  PublishContext,
  PublishResult,
} from "./types";
import { PluginRegistry } from "./registry";
import {
  validatePluginSet,
  type CandidatePlugin,
  type CandidatePluginSet,
  type ConfigValidationReport,
} from "./validation";
import { HealthAggregator } from "./health-aggregator";
import { Publisher, type DeliveryOptions } from "./publisher";
import { RealismEngine } from "../realism/RealismEngine";
import type { RealismConfig, RealismStatus } from "../realism/types";
import { createLogger } from "../utils/logger";
import { collectSecrets, restoreRedactedConfig } from "../utils/redact";
import { registerSecrets, safeErrorMessage } from "../utils/secrets";

const logger = createLogger("PluginManager");

/** Default cadence for the unhealthy-sink reconnect loop (ms). */
const DEFAULT_SINK_RECONNECT_INTERVAL_MS = 30_000;

/**
 * PluginManager — backward-compatible facade that delegates to focused classes.
 *
 * - PluginRegistry  handles registration, discovery, metadata, and config redaction
 * - HealthAggregator handles health-check coordination
 * - Publisher        handles fan-out publishing to sinks
 *
 * PluginManager retains lifecycle orchestration (connect/disconnect/shutdown)
 * and configuration state, plus the data-read path (getVehicles/getFleets).
 */
export class PluginManager {
  readonly registry = new PluginRegistry();
  private readonly healthAggregator = new HealthAggregator();
  private readonly publisher = new Publisher();

  private activeSource: DataSource | null = null;
  private activeSinks = new Map<string, DataSink>();

  private config: AdapterConfig = {
    activeSource: null,
    activeSinks: [],
    sourceConfig: {},
    sinkConfig: {},
  };

  private readonly realism: RealismEngine;

  /** Handle for the periodic sink-reconnect loop; null when not running. */
  private sinkReconnectTimer: ReturnType<typeof setInterval> | null = null;
  /** Guards against overlapping reconnect sweeps if one runs long. */
  private reconnecting = false;

  constructor(realismConfig: Record<string, unknown> = {}) {
    this.realism = new RealismEngine({
      publish: (updates) => this.publisher.publishUpdates(updates, this.activeSinks),
      config: realismConfig,
    });
  }

  /**
   * Apply the delivery-hardening options (opt-in outbox/DLQ + per-sink circuit
   * breaker) resolved from the startup configuration. Called once from
   * `startup()`; with no options the defaults apply (breaker on, outbox off,
   * i.e. the historical at-most-once behaviour).
   */
  setDeliveryOptions(options: DeliveryOptions): void {
    this.publisher.configure(options);
  }

  /** Buffered-update counts per sink; empty unless the outbox is enabled. */
  getPendingOutbox(): Record<string, number> {
    return this.publisher.pendingOutbox();
  }

  registerSource(type: string, factory: () => DataSource): void {
    this.registry.registerSource(type, factory);
  }

  registerSink(type: string, factory: () => DataSink): void {
    this.registry.registerSink(type, factory);
  }

  async setSource(type: string, pluginConfig: PluginConfig = {}): Promise<void> {
    const factory = this.registry.getSourceFactory(type);
    if (!factory) {
      throw new Error(
        `Unknown source type: ${type} (valid types: ${this.registry.getSourceTypes().join(", ")})`
      );
    }

    const source = factory();
    this.registry.cacheSourceMeta(type, source);
    const resolved = this.resolveConfig(
      pluginConfig,
      this.config.sourceConfig[type],
      source.configSchema
    );
    await source.connect(resolved);

    if (this.activeSource) {
      try {
        await this.activeSource.disconnect();
      } catch {
        // Best-effort disconnect — new source is already connected
      }
    }

    this.activeSource = source;
    this.config.activeSource = type;
    this.config.sourceConfig[type] = resolved;
  }

  async addSink(type: string, pluginConfig: PluginConfig = {}): Promise<void> {
    const factory = this.registry.getSinkFactory(type);
    if (!factory) {
      throw new Error(
        `Unknown sink type: ${type} (valid types: ${this.registry.getSinkTypes().join(", ")})`
      );
    }

    const sink = factory();
    this.registry.cacheSinkMeta(type, sink);
    const resolved = this.resolveConfig(
      pluginConfig,
      this.config.sinkConfig[type],
      sink.configSchema
    );
    await sink.connect(resolved);

    // Remove existing sink of same type (now safe because new one connected)
    if (this.activeSinks.has(type)) {
      await this.activeSinks.get(type)!.disconnect();
    }

    this.activeSinks.set(type, sink);

    if (!this.config.activeSinks.includes(type)) {
      this.config.activeSinks.push(type);
    }
    this.config.sinkConfig[type] = resolved;
  }

  /**
   * Swap redaction placeholders for the stored secrets (a client may post back
   * what `GET /config` returned), and register the resulting secrets so driver
   * errors and log lines are cleaned of them, a failed connect included.
   */
  private resolveConfig(
    posted: PluginConfig,
    stored: PluginConfig | undefined,
    schema: ConfigField[] = []
  ): PluginConfig {
    const resolved = restoreRedactedConfig(posted, stored, schema);
    registerSecrets(collectSecrets(resolved, schema));
    return resolved;
  }

  async removeSink(type: string): Promise<void> {
    const sink = this.activeSinks.get(type);
    if (sink) {
      await sink.disconnect();
      this.activeSinks.delete(type);
      this.config.activeSinks = this.config.activeSinks.filter((t) => t !== type);
    }
  }

  /**
   * Start a periodic, health-driven reconnect loop for sinks.
   *
   * Startup already skips a sink whose backend is down, but a broker that dies
   * AFTER startup would otherwise stay broken forever (publishes report
   * partial/failure indefinitely) until a manual re-add via the API. This loop
   * health-checks each active sink and re-`addSink`s any unhealthy one with its
   * last-known config, recovering automatically once the backend returns.
   *
   * Idempotent: a second call is a no-op while a loop is already running. The
   * timer is `unref`'d so it never keeps the process alive on its own.
   */
  startSinkReconnectLoop(intervalMs: number = DEFAULT_SINK_RECONNECT_INTERVAL_MS): void {
    if (this.sinkReconnectTimer) return;
    this.sinkReconnectTimer = setInterval(() => {
      void this.reconnectUnhealthySinks();
    }, intervalMs);
    this.sinkReconnectTimer.unref?.();
  }

  /** Stop the periodic sink-reconnect loop (no-op if not running). */
  stopSinkReconnectLoop(): void {
    if (this.sinkReconnectTimer) {
      clearInterval(this.sinkReconnectTimer);
      this.sinkReconnectTimer = null;
    }
  }

  /**
   * One reconnect sweep: health-check every active sink and re-connect any that
   * is unhealthy, reusing its stored config. Re-entrancy guarded so a slow sweep
   * never overlaps the next tick. Errors are logged, never thrown — a sink whose
   * backend is still down simply stays unhealthy until the next sweep.
   *
   * This sweep is also where the two delivery-hardening pieces are driven, so
   * they compose with the existing loop instead of adding timers of their own:
   *  - a sink that proves healthy (either straight away or after a successful
   *    reconnect) gets its **circuit breaker closed**, so publishes resume on
   *    the next `POST /sync` rather than waiting out the breaker cooldown;
   *  - and its **outbox is flushed**, redelivering whatever was buffered while
   *    it was down. Redelivery latency is therefore bounded by this loop's
   *    interval.
   *
   * Returns the list of sink types that were successfully reconnected (useful
   * for tests and for callers that want to observe recovery).
   */
  async reconnectUnhealthySinks(): Promise<string[]> {
    if (this.reconnecting) return [];
    this.reconnecting = true;
    const reconnected: string[] = [];
    try {
      const entries = Array.from(this.activeSinks.entries());
      for (const [type, sink] of entries) {
        let healthy = false;
        try {
          healthy = (await sink.healthCheck()).healthy;
        } catch (err) {
          logger.warn(
            { sink: type, err: err instanceof Error ? err.message : err },
            "Sink health check threw during reconnect sweep — treating as unhealthy"
          );
        }
        if (healthy) {
          await this.resumeSink(type, sink, "sink health probe succeeded");
          continue;
        }

        const config = this.config.sinkConfig[type] ?? {};
        try {
          // addSink connects a fresh instance and only swaps it in on success,
          // so a failed reconnect leaves the previous (broken) sink in place.
          await this.addSink(type, config);
          reconnected.push(type);
          logger.info({ sink: type }, "Reconnected previously-unhealthy sink");
          const fresh = this.activeSinks.get(type);
          if (fresh) await this.resumeSink(type, fresh, "sink reconnected");
        } catch (err) {
          logger.warn(
            { sink: type, err: err instanceof Error ? err.message : err },
            "Sink reconnect attempt failed — will retry on the next sweep"
          );
        }
      }
    } finally {
      this.reconnecting = false;
    }
    return reconnected;
  }

  /**
   * A sink is confirmed reachable: close its circuit breaker and redeliver
   * anything its outbox buffered while it was down. Both are no-ops in the
   * default configuration (breaker already closed, outbox disabled), so a
   * healthy stack pays nothing for them. Never throws — a flush that fails
   * leaves the batches buffered for the next sweep.
   */
  private async resumeSink(type: string, sink: DataSink, reason: string): Promise<void> {
    this.publisher.onSinkHealthy(type, reason);
    try {
      await this.publisher.flushOutbox(type, sink);
    } catch (err) {
      logger.warn(
        { sink: type, err: err instanceof Error ? err.message : err },
        "Outbox flush failed during reconnect sweep — buffered updates stay queued"
      );
    }
  }

  async getVehicles(): Promise<ExportVehicle[]> {
    if (!this.activeSource) return [];
    return this.activeSource.getVehicles();
  }

  async getFleets(): Promise<Fleet[]> {
    if (!this.activeSource || !this.activeSource.getFleets) return [];
    return this.activeSource.getFleets();
  }

  async publishUpdates(updates: VehicleUpdate[], context?: PublishContext): Promise<IngestResult> {
    // When realism is disabled the publish is synchronous and the request
    // context flows straight to the sinks. When enabled, updates are buffered
    // and re-emitted later by the engine scheduler, by which point the request
    // is long gone — so no per-request correlation id is threaded through that
    // async path (it stays null, which is honest).
    return this.realism.ingest(updates, context);
  }

  /**
   * Publish straight to the active sinks, bypassing the manager's realism
   * engine. Used by the replay emitter, which owns its own virtual-clock-driven
   * RealismEngine and so must not double-apply degradation here.
   */
  async publishToSinks(updates: VehicleUpdate[], context?: PublishContext): Promise<PublishResult> {
    return this.publisher.publishUpdates(updates, this.activeSinks, context);
  }

  getRealismConfig(): RealismConfig {
    return this.realism.getConfig();
  }

  setRealismConfig(partial: Record<string, unknown>): RealismConfig {
    return this.realism.reconfigure(partial);
  }

  getRealismStatus(): RealismStatus {
    return this.realism.getStatus();
  }

  async getStatus(): Promise<AdapterStatus> {
    return this.healthAggregator.getStatus(
      this.activeSource,
      this.activeSinks,
      this.registry.getSourceInfos(),
      this.registry.getSinkInfos()
    );
  }

  /**
   * Dry-run validation of a candidate plugin set against the registered
   * plugins' `configSchema`s.
   *
   * Pure and side-effect free: nothing is instantiated, connected, replaced or
   * removed, and no backend is contacted. It answers "is this configuration
   * well-formed, and what would it activate?" — never "is the backend up?".
   */
  validateConfig(candidate: CandidatePluginSet): ConfigValidationReport {
    const resolve = (
      plugin: CandidatePlugin,
      stored: PluginConfig | undefined,
      schema: ConfigField[]
    ): CandidatePlugin => {
      try {
        return { ...plugin, config: restoreRedactedConfig(plugin.config ?? {}, stored, schema) };
      } catch (err) {
        const issue = { field: null, severity: "error" as const, message: safeErrorMessage(err) };
        return { ...plugin, issues: [issue] };
      }
    };
    const { source, sinks } = candidate;
    return validatePluginSet(
      {
        source:
          source &&
          resolve(
            source,
            this.config.sourceConfig[source.type],
            this.registry.getSourceSchema(source.type)
          ),
        sinks: sinks?.map((sink) =>
          resolve(sink, this.config.sinkConfig[sink.type], this.registry.getSinkSchema(sink.type))
        ),
      },
      this.registry
    );
  }

  getConfig(): AdapterConfig {
    return { ...this.config };
  }

  getSafeConfig(): AdapterConfig {
    const cfg = this.getConfig();
    return {
      ...cfg,
      sourceConfig: this.registry.redactSourceConfig(cfg.sourceConfig),
      sinkConfig: this.registry.redactSinkConfig(cfg.sinkConfig),
    };
  }

  async shutdown(): Promise<void> {
    this.stopSinkReconnectLoop();
    this.realism.stop();
    // The outbox is in-memory only: anything still buffered dies with the
    // process. Say so loudly rather than pretending the data was delivered.
    const pending = this.publisher.discardOutbox();
    for (const [sink, updates] of Object.entries(pending)) {
      logger.warn(
        { sink, updates },
        "Shutting down with updates still buffered in the in-memory outbox — they are lost (the outbox is not restart-durable)"
      );
    }
    if (this.activeSource) await this.activeSource.disconnect();
    for (const sink of this.activeSinks.values()) {
      await sink.disconnect();
    }
    this.activeSinks.clear();
    this.activeSource = null;
  }
}
