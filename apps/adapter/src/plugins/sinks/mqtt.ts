import { randomUUID } from "node:crypto";
import type { IClientOptions } from "mqtt";
import type {
  ConfigField,
  DataSink,
  HealthCheckResult,
  PluginConfig,
  PublishContext,
  SinkItemFailure,
  SinkPublishResult,
} from "../types";
import type { VehicleUpdate } from "../../types";
import { createLogger } from "../../utils/logger";
import { coerceBoolean } from "../coerce";
import { chunk } from "../format/chunking";
import { expandContexts, type ContextDefaults } from "../format/context";
import { parsePayloadTemplate, resolveTemplate, type PayloadTemplate } from "../format/template";
import { parseTopicTemplate, validateTopicName, type TopicTemplate } from "../format/topic";
import { readCertMaterial } from "../tls";
import { errorText, MqttConnection, type MqttMessage } from "./mqtt-connection";

const logger = createLogger("MqttSink");

const DEFAULT_TOPIC = "moveet/vehicles/{id}/position";
const DEFAULT_BATCH_TOPIC = "moveet/vehicles/positions";

/** Budget for the final "offline" message and DISCONNECT on shutdown (ms). */
const CLOSE_TIMEOUT_MS = 2_000;
const HEALTH_CHECK_TIMEOUT_MS = 3_000;
/**
 * What Mosquitto allows its MQTT 5 clients by default. A 3.1.1 broker cannot
 * announce a limit: with 50 or more, a burst of 5000 updates overflowed
 * Mosquitto's subscriber queues, which it does not report to the publisher.
 */
const DEFAULT_MAX_INFLIGHT = 20;
/** Ceiling for the doubling delay between the sink's own reconnect attempts (ms). */
const MAX_RECONNECT_DELAY_MS = 30_000;

/**
 * Stable for the life of the process, so a sink that replaces another one takes
 * over its session instead of leaving a second client connected.
 */
const DEFAULT_CLIENT_ID = `moveet-adapter-${randomUUID().slice(0, 8)}`;

const SECURE_PROTOCOLS = ["mqtts:", "wss:"];
const PROTOCOLS = ["mqtt:", "ws:", ...SECURE_PROTOCOLS];

type QoS = 0 | 1 | 2;

interface TlsConfig {
  ca?: unknown;
  cert?: unknown;
  key?: unknown;
  passphrase?: string;
  rejectUnauthorized: boolean;
}

interface MqttSinkConfig {
  url: URL;
  protocolVersion: 4 | 5;
  clientId: string;
  username?: string;
  password?: string;
  tls: TlsConfig | null;
  topic: TopicTemplate;
  qos: QoS;
  retain: boolean;
  payloadTemplate: PayloadTemplate | null;
  fanOut: string | null;
  defaults: ContextDefaults;
  batchMode: boolean;
  batchSize: number;
  availabilityTopic: string | null;
  keepaliveSeconds: number;
  connectTimeoutMs: number;
  publishTimeoutMs: number;
  reconnectPeriodMs: number;
  maxInflight: number;
}

function text(value: unknown): string | undefined {
  return value === undefined || value === null || value === "" ? undefined : String(value);
}

function integer(config: PluginConfig, name: string, fallback: number, min: number, max: number) {
  const raw = config[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`MQTT sink: ${name} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

/** Parse the broker URL. Errors never quote it, since it may hold credentials. */
function parseUrl(raw: unknown): URL {
  if (!text(raw)) throw new Error("MQTT sink requires url");
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error("MQTT sink: url is not a valid URL (expected e.g. mqtt://localhost:1883)");
  }
  if (!PROTOCOLS.includes(url.protocol)) {
    throw new Error("MQTT sink: url must start with mqtt://, mqtts://, ws:// or wss://");
  }
  if (!url.hostname) throw new Error("MQTT sink: url has no host");
  if (url.username || url.password) {
    throw new Error(
      "MQTT sink: put credentials in the username and password fields, not in the url"
    );
  }
  return url;
}

function parseTls(config: PluginConfig, url: URL): TlsConfig | null {
  const ca = text(config.tlsCa);
  const cert = text(config.tlsCert);
  const key = text(config.tlsKey);
  if (!SECURE_PROTOCOLS.includes(url.protocol)) {
    if (ca || cert || key) {
      // Connecting anyway would send everything in clear text.
      throw new Error("MQTT sink: TLS options need an mqtts:// or wss:// url");
    }
    return null;
  }
  if (Boolean(cert) !== Boolean(key)) {
    throw new Error("MQTT sink: tlsCert and tlsKey must be set together");
  }
  return {
    ca,
    cert,
    key,
    passphrase: text(config.tlsKeyPassphrase),
    rejectUnauthorized: coerceBoolean(config.tlsRejectUnauthorized, true),
  };
}

/**
 * Turn raw plugin config into checked settings. Pure: reads no file and opens no
 * connection, so `POST /config/validate` can run it.
 */
function parseConfig(config: PluginConfig): MqttSinkConfig {
  const url = parseUrl(config.url);
  const version = text(config.protocolVersion) ?? "3.1.1";
  if (version !== "3.1.1" && version !== "5") {
    throw new Error("MQTT sink: protocolVersion must be 3.1.1 or 5");
  }
  const username = text(config.username);
  const password = text(config.password);
  if (password && !username) throw new Error("MQTT sink: password needs a username");

  const batchMode = coerceBoolean(config.batchMode, false);
  const template = text(config.topic) ?? (batchMode ? DEFAULT_BATCH_TOPIC : DEFAULT_TOPIC);
  const availabilityTopic = text(config.availabilityTopic) ?? null;
  if (availabilityTopic) validateTopicName(availabilityTopic, "MQTT sink: availabilityTopic");

  const altitude = Number(config.defaultAltitude ?? 0);
  const accuracy = Number(config.defaultAccuracy ?? 5);
  return {
    url,
    protocolVersion: version === "5" ? 5 : 4,
    clientId: text(config.clientId) ?? DEFAULT_CLIENT_ID,
    username,
    password,
    tls: parseTls(config, url),
    topic: parseTopicTemplate(template, "MQTT sink: topic"),
    qos: integer(config, "qos", 1, 0, 2) as QoS,
    retain: coerceBoolean(config.retain, false),
    payloadTemplate: parsePayloadTemplate(config.payloadTemplate, "MQTT sink: payloadTemplate"),
    fanOut: text(config.fanOut) ?? null,
    defaults: {
      altitude: Number.isFinite(altitude) ? altitude : 0,
      accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 5,
    },
    batchMode,
    batchSize: integer(config, "batchSize", 500, 0, 100_000),
    availabilityTopic,
    keepaliveSeconds: integer(config, "keepaliveSeconds", 30, 0, 65_535),
    connectTimeoutMs: integer(config, "connectTimeoutMs", 5_000, 1, 600_000),
    publishTimeoutMs: integer(config, "publishTimeoutMs", 5_000, 1, 600_000),
    reconnectPeriodMs: integer(config, "reconnectPeriodMs", 1_000, 0, 3_600_000),
    maxInflight: integer(config, "maxInflight", DEFAULT_MAX_INFLIGHT, 1, 65_535),
  };
}

function clientOptions(config: MqttSinkConfig): IClientOptions {
  const { url, tls } = config;
  const websocket = url.protocol === "ws:" || url.protocol === "wss:";
  return {
    protocol: url.protocol.slice(0, -1) as IClientOptions["protocol"],
    // Sockets want a bare IPv6 address, a ws:// URL wants it in brackets.
    hostname: websocket ? url.hostname : url.hostname.replace(/^\[|\]$/g, ""),
    ...(url.port ? { port: Number(url.port) } : {}),
    ...(websocket ? { path: `${url.pathname}${url.search}` } : {}),
    clientId: config.clientId,
    protocolVersion: config.protocolVersion,
    clean: true,
    ...(config.username ? { username: config.username } : {}),
    ...(config.password ? { password: config.password } : {}),
    keepalive: config.keepaliveSeconds,
    // Each MqttConnection is used once; see its class comment.
    reconnectPeriod: 0,
    queueQoSZero: false,
    // MqttConnection enforces the real, overall bound.
    connectTimeout: config.connectTimeoutMs * 2,
    ...(config.availabilityTopic
      ? { will: { topic: config.availabilityTopic, payload: "offline", qos: 1, retain: true } }
      : {}),
    ...(tls
      ? {
          ...(tls.ca ? { ca: readCertMaterial(tls.ca, "MQTT sink: tlsCa") } : {}),
          ...(tls.cert ? { cert: readCertMaterial(tls.cert, "MQTT sink: tlsCert") } : {}),
          ...(tls.key ? { key: readCertMaterial(tls.key, "MQTT sink: tlsKey") } : {}),
          ...(tls.passphrase ? { passphrase: tls.passphrase } : {}),
          rejectUnauthorized: tls.rejectUnauthorized,
        }
      : {}),
  };
}

/** A message plus what it stands for in the sink's result. */
interface PlannedMessage extends MqttMessage {
  itemId: string;
  updates: number;
}

export class MqttSink implements DataSink {
  readonly type = "mqtt";
  readonly name = "MQTT";
  readonly configSchema: ConfigField[] = [
    {
      name: "url",
      label: "Broker URL",
      type: "string",
      required: true,
      placeholder: "mqtt://localhost:1883",
      description:
        "mqtt://, mqtts://, ws:// or wss://. Credentials go in the username and password fields.",
    },
    {
      name: "protocolVersion",
      advanced: "connection",
      label: "MQTT Version",
      type: "select",
      default: "3.1.1",
      options: [
        { label: "3.1.1", value: "3.1.1" },
        { label: "5", value: "5" },
      ],
    },
    {
      name: "clientId",
      advanced: "connection",
      label: "Client ID",
      type: "string",
      description:
        "Must be unique per broker. Unset = moveet-adapter- plus a random suffix, fixed for the life of the process.",
    },
    { name: "username", label: "Username", type: "string" },
    { name: "password", label: "Password", type: "password" },
    {
      name: "topic",
      label: "Topic",
      type: "string",
      default: DEFAULT_TOPIC,
      placeholder: "fleet/{fleetId|unassigned}/vehicle/{id}/position",
      description:
        "Placeholders are dot-paths into the message context: {id}, {type}, {metadata.region}, {device.id}. {fleetId} is short for {metadata.fleetId}. {path|text} falls back to text. Special characters in values are percent-encoded. In batch mode, updates that share a topic share a message.",
    },
    {
      name: "qos",
      label: "QoS",
      type: "select",
      default: "1",
      options: [
        { label: "At most once (0)", value: "0" },
        { label: "At least once (1)", value: "1" },
        { label: "Exactly once (2)", value: "2" },
      ],
      description: "With QoS 0 the broker does not confirm, so lost messages are not reported.",
    },
    {
      name: "retain",
      advanced: "delivery",
      label: "Retain",
      type: "boolean",
      default: false,
      description: "Ask the broker to keep the last message of each topic for new subscribers.",
    },
    {
      name: "payloadTemplate",
      advanced: "payload",
      label: "Payload Template (JSON)",
      type: "json",
      placeholder:
        'Default: the update as JSON. Values: paths ("lat"), literals ("=const", 0, true, null), or nested objects.',
    },
    {
      name: "fanOut",
      advanced: "payload",
      label: "Fan-out Array Path",
      type: "string",
      placeholder: "e.g. metadata.devices",
      description:
        "Optional dot-path to an array. One message per element, reachable as device.* in topic and payloadTemplate. Missing/empty array = no messages.",
    },
    {
      name: "batchMode",
      advanced: "delivery",
      label: "Batch Mode",
      type: "boolean",
      default: false,
      description:
        'Send {"vehicles":[...],"timestamp":...} instead of one message per vehicle. The default topic becomes moveet/vehicles/positions.',
    },
    {
      name: "batchSize",
      advanced: "delivery",
      label: "Max Batch Size",
      type: "number",
      default: 500,
      description: "Batch mode only: most vehicles in one message (0 = no limit).",
    },
    {
      name: "availabilityTopic",
      advanced: "delivery",
      label: "Availability Topic",
      type: "string",
      placeholder: "moveet/adapter/availability",
      description:
        "Unset = off. Retained online/offline status of the adapter, with a last will so a crash is reported as offline.",
    },
    {
      name: "keepaliveSeconds",
      label: "Keepalive (s)",
      type: "number",
      default: 30,
      advanced: "connection",
    },
    {
      name: "connectTimeoutMs",
      label: "Connect Timeout (ms)",
      type: "number",
      default: 5000,
      advanced: "connection",
    },
    {
      name: "publishTimeoutMs",
      advanced: "delivery",
      label: "Publish Timeout (ms)",
      type: "number",
      default: 5000,
      description:
        "Bound on one publish call. Messages the broker has not confirmed by then are reported as failed and the connection is replaced.",
    },
    {
      name: "reconnectPeriodMs",
      advanced: "connection",
      label: "Reconnect Delay (ms)",
      type: "number",
      default: 1000,
      description:
        "First delay after losing the broker; doubles up to 30 s. 0 = leave it to the adapter's reconnect sweep.",
    },
    {
      name: "maxInflight",
      advanced: "delivery",
      label: "Max In-flight",
      type: "number",
      default: DEFAULT_MAX_INFLIGHT,
      description:
        "Unconfirmed messages at once. An MQTT 5 broker can lower it. Higher is faster, but a broker may then drop messages for subscribers that fall behind.",
    },
    {
      name: "tlsCa",
      advanced: "tls",
      label: "TLS CA",
      type: "string",
      placeholder: "/certs/ca.pem (path) or inline PEM",
    },
    {
      name: "tlsCert",
      advanced: "tls",
      label: "TLS Client Cert",
      type: "string",
      placeholder: "/certs/client.pem (path) or inline PEM",
    },
    {
      name: "tlsKey",
      advanced: "tls",
      label: "TLS Client Key",
      type: "password",
      placeholder: "/certs/client.key (path) or inline PEM",
    },
    {
      name: "tlsKeyPassphrase",
      label: "TLS Client Key Passphrase",
      type: "password",
      advanced: "tls",
    },
    {
      name: "tlsRejectUnauthorized",
      advanced: "tls",
      label: "TLS Reject Unauthorized",
      type: "boolean",
      default: true,
      description: "Set false to skip cert-chain verification (dev only).",
    },
    {
      name: "defaultAltitude",
      advanced: "payload",
      label: "Default Altitude (m)",
      type: "number",
      default: 0,
      description: "Value of the altitude path in payloadTemplate, for maps without heights.",
    },
    {
      name: "defaultAccuracy",
      advanced: "payload",
      label: "Default Accuracy (m)",
      type: "number",
      default: 5,
      description: "Value of the accuracy path in payloadTemplate when the update has none.",
    },
  ];

  /**
   * Which sink last announced itself on an availability topic. When a sink is
   * replaced, the new one says "online" before the old one is disconnected, and
   * the old one must not follow up with a retained "offline".
   */
  private static readonly announcedBy = new Map<string, MqttSink>();

  private config: MqttSinkConfig | null = null;
  private connection: MqttConnection | null = null;
  private lastError: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Aborted by disconnect(): cancels an attempt in progress, prevents new ones. */
  private lifetime = new AbortController();

  validateConfig(config: PluginConfig): string[] {
    try {
      parseConfig(config);
      return [];
    } catch (err) {
      return [errorText(err)];
    }
  }

  async connect(config: PluginConfig): Promise<void> {
    this.config = parseConfig(config);
    this.lifetime = new AbortController();
    try {
      await this.open(this.config);
    } catch (err) {
      this.config = null;
      throw err;
    }
  }

  private async open(config: MqttSinkConfig): Promise<void> {
    const broker = `${config.url.protocol}//${config.url.host}`;
    const { signal } = this.lifetime;
    let connection: MqttConnection;
    try {
      connection = await MqttConnection.open({
        client: clientOptions(config),
        timeoutMs: config.connectTimeoutMs,
        maxInflight: config.maxInflight,
        announce: this.availability(config, "online"),
        signal,
      });
    } catch (err) {
      throw new Error(`MQTT sink: cannot connect to ${broker}: ${errorText(err)}`);
    }
    if (config.availabilityTopic) {
      MqttSink.announcedBy.set(`${broker} ${config.availabilityTopic}`, this);
    }
    this.connection = connection;
    this.lastError = null;
    void connection.lost.then((reason) => {
      this.connection = null;
      this.lastError = reason;
      if (signal.aborted) return;
      logger.warn({ broker, reason }, "Lost the MQTT broker");
      this.scheduleReconnect(config, config.reconnectPeriodMs);
    });
  }

  /**
   * Recover from a short interruption without waiting for the manager's sweep.
   * The sweep still covers the rest: it replaces this sink, and disconnect()
   * then stops these attempts.
   */
  private scheduleReconnect(config: MqttSinkConfig, delayMs: number): void {
    if (config.reconnectPeriodMs === 0 || this.lifetime.signal.aborted) return;
    this.reconnectTimer = setTimeout(() => {
      this.open(config).then(
        () => logger.info("Reconnected to the MQTT broker"),
        (err) => {
          this.lastError = errorText(err);
          logger.debug({ err: this.lastError }, "MQTT reconnect attempt failed");
          this.scheduleReconnect(config, Math.min(delayMs * 2, MAX_RECONNECT_DELAY_MS));
        }
      );
    }, delayMs);
    this.reconnectTimer.unref();
  }

  async disconnect(): Promise<void> {
    this.lifetime.abort();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const { config, connection } = this;
    this.config = null;
    this.connection = null;
    if (!config) return;

    const key = `${config.url.protocol}//${config.url.host} ${config.availabilityTopic}`;
    const announced = MqttSink.announcedBy.get(key) === this;
    if (announced) MqttSink.announcedBy.delete(key);
    await connection?.close(
      CLOSE_TIMEOUT_MS,
      announced ? this.availability(config, "offline") : undefined
    );
  }

  private availability(
    config: MqttSinkConfig,
    status: "online" | "offline"
  ): MqttMessage | undefined {
    if (!config.availabilityTopic) return undefined;
    return {
      topic: config.availabilityTopic,
      payload: status,
      options: { qos: 1, retain: true },
    };
  }

  async publishUpdates(
    updates: VehicleUpdate[],
    context?: PublishContext
    // biome-ignore lint/suspicious/noConfusingVoidType: matches the DataSink contract
  ): Promise<SinkPublishResult | void> {
    const { config, connection } = this;
    if (!config || !connection) {
      throw new Error(`MQTT sink not connected${this.lastError ? ` (${this.lastError})` : ""}`);
    }
    if (updates.length === 0) return;

    const { attempted, messages, failures } = this.plan(config, updates, context);
    let succeeded = 0;
    if (messages.length > 0) {
      // Replacing the connection is what makes the bound real: an unconfirmed
      // message can then neither pile up in the client nor arrive later.
      const timer = setTimeout(
        () => connection.drop(`not confirmed within ${config.publishTimeoutMs}ms`),
        config.publishTimeoutMs
      );
      const results = await Promise.allSettled(messages.map((m) => connection.publish(m)));
      clearTimeout(timer);
      results.forEach((result, i) => {
        if (result.status === "fulfilled") succeeded += messages[i].updates;
        else failures.push({ itemId: messages[i].itemId, error: errorText(result.reason) });
      });
    }

    if (failures.length > 0) {
      const summary = `${succeeded} of ${attempted} MQTT updates delivered. First error: ${failures[0].error}`;
      // Nothing got through: throw, so the publisher counts a whole-sink failure.
      if (succeeded === 0) throw new Error(summary);
      logger.warn({ attempted, succeeded, failedMessages: failures.length }, summary);
    }
    return { attempted, succeeded, failures };
  }

  /** Render topics and payloads. An update without a valid topic is a failure. */
  private plan(config: MqttSinkConfig, updates: VehicleUpdate[], context?: PublishContext) {
    const now = Date.now();
    const failures: SinkItemFailure[] = [];
    const items: Array<{ id: string; topic: string; body: Record<string, unknown> }> = [];
    let attempted = 0;

    for (const update of updates) {
      for (const message of expandContexts([update], config.fanOut, config.defaults)) {
        attempted++;
        try {
          const body = config.payloadTemplate
            ? resolveTemplate(config.payloadTemplate, message)
            : {
                ...update,
                timestamp: update.timestamp ?? now,
                ...(message.device === undefined ? {} : { device: message.device }),
              };
          items.push({ id: update.id, topic: config.topic.render(message), body });
        } catch (err) {
          failures.push({ itemId: update.id, error: errorText(err) });
        }
      }
    }

    const options = this.publishOptions(config, context);
    const messages: PlannedMessage[] = [];
    if (config.batchMode) {
      const timestamp = new Date(now).toISOString();
      for (const [topic, group] of Map.groupBy(items, (item) => item.topic)) {
        for (const part of chunk(group, config.batchSize)) {
          const payload = JSON.stringify({ vehicles: part.map((item) => item.body), timestamp });
          messages.push({ itemId: topic, topic, payload, options, updates: part.length });
        }
      }
    } else {
      for (const { id, topic, body } of items) {
        messages.push({ itemId: id, topic, payload: JSON.stringify(body), options, updates: 1 });
      }
    }
    return { attempted, messages, failures };
  }

  private publishOptions(config: MqttSinkConfig, context?: PublishContext) {
    const { qos, retain } = config;
    if (config.protocolVersion !== 5) return { qos, retain };
    const requestId = context?.correlationId;
    return {
      qos,
      retain,
      properties: {
        contentType: "application/json",
        ...(requestId ? { userProperties: { "x-request-id": requestId } } : {}),
      },
    };
  }

  async healthCheck(): Promise<HealthCheckResult> {
    if (!this.connection) return { healthy: false, message: this.lastError ?? "not connected" };
    const start = Date.now();
    try {
      await this.connection.ping(HEALTH_CHECK_TIMEOUT_MS);
      return { healthy: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { healthy: false, message: errorText(err), latencyMs: Date.now() - start };
    }
  }
}
