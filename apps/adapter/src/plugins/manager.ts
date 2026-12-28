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
import { NotConnectedSink, NotConnectedSource } from "./not-connected";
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
  /** The same guard for {@link reconnectSource}, which a slow sink must not hold up. */
  private reconnectingSource = false;

  constructor(realismConfig: Record<string, unknown> = {}) {
    this.realism = new RealismEngine({
      publish: (updates, context) =>
        this.publisher.publishUpdates(updates, this.activeSinks, context),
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
    await this.installSource(type, pluginConfig);
  }

  /**
   * Connect a fresh source and swap it in for the active one. With `replaces`,
   * only while that instance is still the active one; see {@link installSink}.
   */
  private async installSource(
    type: string,
    pluginConfig: PluginConfig,
    replaces?: DataSource
  ): Promise<boolean> {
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

    const previous = this.activeSource;
    if (replaces && previous !== replaces) {
      await this.disconnectSource(source);
      return false;
    }

    this.activateSource(type, source, resolved);

    // Best-effort disconnect — new source is already connected
    await this.disconnectSource(previous);
    return true;
  }

  private activateSource(type: string, source: DataSource, pluginConfig: PluginConfig): void {
    this.activeSource = source;
    this.config.activeSource = type;
    this.config.sourceConfig[type] = pluginConfig;
  }

  /**
   * Set the configured source at startup. Unlike {@link setSource}, a source that
   * cannot connect still becomes the active one, so it is reported as unhealthy
   * and reading vehicles fails instead of returning an empty roster, and the
   * reconnect loop retries it. Returns the connect error, or null when the source
   * is connected.
   */
  async startSource(type: string, pluginConfig: PluginConfig = {}): Promise<Error | null> {
    try {
      await this.setSource(type, pluginConfig);
      return null;
    } catch (err) {
      if (!this.registry.getSourceFactory(type)) throw err;
      const error = err instanceof Error ? err : new Error(String(err));
      this.activateSource(type, new NotConnectedSource(type, error.message), pluginConfig);
      return error;
    }
  }

  /**
   * Add a configured sink at startup. Unlike {@link addSink}, a sink that cannot
   * connect still becomes active: it is reported as unhealthy, its publishes fail
   * (and are buffered when the outbox is on), and the reconnect sweep retries it,
   * exactly as for a sink that dies later. Returns the connect error, or null when
   * the sink is connected.
   */
  async startSink(type: string, pluginConfig: PluginConfig = {}): Promise<Error | null> {
    try {
      await this.installSink(type, pluginConfig);
      return null;
    } catch (err) {
      if (!this.registry.getSinkFactory(type)) throw err;
      const error = err instanceof Error ? err : new Error(String(err));
      this.activateSink(type, new NotConnectedSink(type, error.message), pluginConfig);
      return error;
    }
  }

  async addSink(type: string, pluginConfig: PluginConfig = {}): Promise<void> {
    await this.installSink(type, pluginConfig);
  }

  /**
   * Connect a fresh sink and swap it in for the active one of the same type.
   *
   * With `replaces`, the swap only happens while that instance is still the
   * active one. The reconnect sweep needs this: connecting can take seconds, and
   * a sink removed or reconfigured meanwhile must not be brought back with its
   * old config. Returns whether the new sink was installed.
   */
  private async installSink(
    type: string,
    pluginConfig: PluginConfig,
    replaces?: DataSink
  ): Promise<boolean> {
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

    const previous = this.activeSinks.get(type);
    if (replaces && previous !== replaces) {
      await this.disconnectSink(type, sink);
      return false;
    }

    this.activateSink(type, sink, resolved);

    // Remove existing sink of same type (now safe because new one connected)
    if (previous) await this.disconnectSink(type, previous);
    return true;
  }

  private activateSink(type: string, sink: DataSink, pluginConfig: PluginConfig): void {
    this.activeSinks.set(type, sink);
    if (!this.config.activeSinks.includes(type)) {
      this.config.activeSinks.push(type);
    }
    this.config.sinkConfig[type] = pluginConfig;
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

  /**
   * Best-effort disconnect. A sink whose backend is gone may well fail to
   * disconnect cleanly, and that must not block replacing or removing it.
   */
  private async disconnectSink(type: string, sink: DataSink): Promise<void> {
    try {
      await sink.disconnect();
    } catch (err) {
      logger.warn(
        { sink: type, err: err instanceof Error ? err.message : err },
        "Sink did not disconnect cleanly"
      );
    }
  }

  private async disconnectSource(source: DataSource | null): Promise<void> {
    try {
      await source?.disconnect();
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : err },
        "Source did not disconnect cleanly"
      );
    }
  }

  async removeSink(type: string): Promise<void> {
    const sink = this.activeSinks.get(type);
    if (sink) {
      this.activeSinks.delete(type);
      this.config.activeSinks = this.config.activeSinks.filter((t) => t !== type);
      await this.disconnectSink(type, sink);
    }
  }

  /**
   * Start a periodic, health-driven reconnect loop for sinks. It also retries a
   * source that could not connect at startup (see {@link reconnectSource}).
   *
   * A sink whose backend is down at startup (see {@link startSink}), or dies
   * later, would otherwise stay broken forever (publishes report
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
      void this.reconnectSource();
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

        // Removed or reconfigured while the health check ran.
        if (this.activeSinks.get(type) !== sink) continue;

        const config = this.config.sinkConfig[type] ?? {};
        try {
          // installSink connects a fresh instance and only swaps it in on success,
          // so a failed reconnect leaves the previous (broken) sink in place.
          if (!(await this.installSink(type, config, sink))) continue;
          reconnected.push(type);
          logger.info({ sink: type }, "Reconnected previously-unhealthy sink");
          const fresh = this.activeSinks.get(type);
          if (fresh) await this.resumeSink(type, fresh, "sink reconnected");
        } catch (err) {
          if (sink instanceof NotConnectedSink) {
            sink.reason = err instanceof Error ? err.message : String(err);
          }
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
   * Retry the source when it could not connect at startup. A source that did
   * connect is left alone even when unhealthy: sources open their connections per
   * read, so they recover by themselves. Errors are logged, never thrown. Returns
   * whether the source was connected.
   */
  async reconnectSource(): Promise<boolean> {
    const source = this.activeSource;
    if (this.reconnectingSource || !(source instanceof NotConnectedSource)) return false;
    this.reconnectingSource = true;
    const { type } = source;
    try {
      const connected = await this.installSource(
        type,
        this.config.sourceConfig[type] ?? {},
        source
      );
      if (connected) logger.info({ source: type }, "Connected the source that was down at startup");
      return connected;
    } catch (err) {
      source.reason = err instanceof Error ? err.message : String(err);
      logger.warn(
        { source: type, err: source.reason },
        "Source connect attempt failed: will retry on the next sweep"
      );
      return false;
    } finally {
      this.reconnectingSource = false;
    }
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
    // Every plugin gets its disconnect, even when another one fails or is slow:
    // they share one shutdown budget.
    const source = this.activeSource;
    const sinks = Array.from(this.activeSinks.entries());
    this.activeSource = null;
    this.activeSinks.clear();
    await Promise.all([
      this.disconnectSource(source),
      ...sinks.map(([type, sink]) => this.disconnectSink(type, sink)),
    ]);
  }
}
