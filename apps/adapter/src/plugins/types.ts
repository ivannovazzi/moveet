import type { ExportVehicle, VehicleUpdate, Fleet } from "../types";

export interface PluginConfig {
  [key: string]: unknown;
}

/** The headings under which a form groups its advanced fields. */
export type AdvancedGroup = "connection" | "delivery" | "payload" | "vehicles" | "tls";

export interface ConfigField {
  name: string;
  label: string;
  type: "string" | "number" | "boolean" | "json" | "password" | "select";
  required?: boolean;
  default?: unknown;
  placeholder?: string;
  description?: string;
  options?: Array<{ label: string; value: string }>;
  /**
   * Most setups leave this field alone: the form keeps it in a closed section,
   * under this heading. Ignored on a required field, which is always shown.
   */
  advanced?: AdvancedGroup;
}

export interface HealthCheckResult {
  healthy: boolean;
  message?: string;
  latencyMs?: number;
}

/** Outcome of publishing a single item (vehicle update, chunk, etc.) within a sink. */
export interface SinkItemFailure {
  /** Identifier for the failed item (e.g. vehicle ID or chunk index). */
  itemId: string;
  error: string;
}

export interface SinkResult {
  type: string;
  success: boolean;
  error?: string;
  /** Per-item failures when the sink supports partial-failure reporting. */
  failures?: SinkItemFailure[];
  /** Total items attempted. */
  attempted?: number;
  /** Total items that succeeded. */
  succeeded?: number;
  /**
   * Updates buffered in the outbox for later redelivery instead of being
   * dropped. Present ONLY when the opt-in outbox is enabled, so the
   * at-most-once (default) result shape is byte-for-byte unchanged.
   */
  buffered?: number;
}

/** Result returned by sinks that support partial-failure reporting. */
export interface SinkPublishResult {
  attempted: number;
  succeeded: number;
  failures: SinkItemFailure[];
}

/**
 * Optional per-publish context threaded from the inbound request through the
 * fan-out to each sink, so a sink can stamp delivered messages with the
 * caller's correlation/trace ids. Optional (and every field defaults to
 * `null`) to preserve behaviour for callers/sinks that don't supply it.
 */
export interface PublishContext {
  /** Inbound `x-request-id` — correlates this publish with the request log. */
  correlationId?: string | null;
  /** Distributed-trace id; derived from the correlation id when not supplied. */
  traceId?: string | null;
}

export interface PublishResult {
  status: "success" | "partial" | "failure";
  sinks: SinkResult[];
}

/** Returned by the realism engine when it accepts updates for async emission. */
export interface AcceptedResult {
  status: "accepted";
  accepted: number;
}

/** Result of routing updates through the realism engine: either a synchronous
 *  per-sink publish result (realism disabled) or an async-accepted ack (enabled). */
export type IngestResult = PublishResult | AcceptedResult;

/**
 * Interface for data source plugins that provide vehicle data.
 *
 * ## Error handling contract
 *
 * All implementations MUST follow these rules:
 *
 * - **`connect()`** MUST throw on configuration errors (e.g. missing required
 *   fields such as `url`, `host`, credentials, etc.).
 *
 * - **`getVehicles()`** MUST throw when the source is not connected (i.e.
 *   `connect()` was never called or `disconnect()` was called). This allows
 *   `PluginManager` to distinguish a connection problem from genuinely empty
 *   data and mark the source as unhealthy.
 *
 * - **`getVehicles()`** MUST throw on network / query / auth errors so that
 *   callers can detect failures rather than silently receiving an empty array.
 *
 * - **`getVehicles()`** returns `[]` **only** when the upstream was
 *   successfully queried and the result set is genuinely empty.
 *
 * - **`healthCheck()`** MUST NOT throw. It returns a `HealthCheckResult` with
 *   `{ healthy: false, message }` on failure.
 */
export interface DataSource {
  readonly type: string;
  readonly name: string;
  readonly configSchema: ConfigField[];
  connect(config: PluginConfig): Promise<void>;
  disconnect(): Promise<void>;
  getVehicles(): Promise<ExportVehicle[]>;
  getFleets?(): Promise<Fleet[]>;
  healthCheck(): Promise<HealthCheckResult>;
}

export interface DataSink {
  readonly type: string;
  readonly name: string;
  readonly configSchema: ConfigField[];
  /**
   * Optional checks that `configSchema` cannot express (a malformed topic, two
   * fields that only work together). Returns one message per problem, without
   * secret values. MUST be pure: it runs on an unconnected instance during config
   * validation, so it must not touch files or the network.
   */
  validateConfig?(config: PluginConfig): string[];
  connect(config: PluginConfig): Promise<void>;
  disconnect(): Promise<void>;
  publishUpdates(
    updates: VehicleUpdate[],
    context?: PublishContext
  ): Promise<SinkPublishResult | void>;
  healthCheck(): Promise<HealthCheckResult>;
}

export interface PluginInfo {
  type: string;
  name: string;
  configSchema: ConfigField[];
}

export interface AdapterConfig {
  activeSource: string | null;
  activeSinks: string[];
  sourceConfig: Record<string, PluginConfig>;
  sinkConfig: Record<string, PluginConfig>;
}

export interface AdapterStatus {
  source: { type: string; healthy: boolean; message?: string } | null;
  sinks: Array<{ type: string; healthy: boolean; message?: string }>;
  availableSources: PluginInfo[];
  availableSinks: PluginInfo[];
}
