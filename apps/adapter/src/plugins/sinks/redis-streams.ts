import Redis, { type RedisOptions } from "ioredis";
import type { VehicleUpdate } from "../../types";
import { createLogger } from "../../utils/logger";
import { configProblems } from "../coerce";
import { chunk } from "../format/chunking";
import { parseTopicTemplate, REDIS_KEY, type TopicTemplate } from "../format/topic";
import type {
  ConfigField,
  DataSink,
  HealthCheckResult,
  PluginConfig,
  SinkPublishResult,
} from "../types";
import {
  BATCH_FIELDS,
  type BatchSettings,
  ConfigReader,
  type OutgoingMessage,
  PAYLOAD_FIELDS,
  type PayloadSettings,
  PLACEHOLDER_HELP,
  planMessages,
  publishResult,
  TLS_FIELDS,
  type TlsSettings,
  tlsOptions,
  within,
} from "./common";
import { errorText } from "./mqtt-connection";
import { RECONNECT_FIELD } from "./reconnecting";

const logger = createLogger("RedisStreamsSink");

const LABEL = "Redis Streams sink";
const DEFAULT_STREAM = "moveet:vehicles:positions";
const DEFAULT_MAX_LENGTH = 100_000;
const DEFAULT_PIPELINE_SIZE = 500;
const MAX_RECONNECT_DELAY_MS = 30_000;
const CLOSE_TIMEOUT_MS = 2_000;

interface RedisStreamsConfig extends PayloadSettings, BatchSettings {
  connection: RedisOptions;
  tls: TlsSettings | null;
  stream: TopicTemplate;
  maxLength: number;
  pipelineSize: number;
  connectTimeoutMs: number;
  publishTimeoutMs: number;
  reconnectPeriodMs: number;
}

function parseConfig(raw: PluginConfig): RedisStreamsConfig {
  const read = new ConfigReader(LABEL, raw);
  const connection: RedisOptions = {
    host: read.text("host") ?? "localhost",
    port: read.integer("port", 6379, 1, 65_535),
    username: read.text("username"),
    password: read.text("password"),
    db: read.integer("db", 0, 0, 1_000_000),
  };
  let secure = false;
  const rawUrl = read.text("url");
  if (rawUrl) {
    const url = read.url("url", rawUrl, ["redis:", "rediss:"]);
    const login = read.urlLogin("url", url);
    secure = url.protocol === "rediss:";
    connection.host = url.hostname.replace(/^\[|\]$/g, "");
    connection.port = url.port ? Number(url.port) : 6379;
    connection.username ??= login.username;
    connection.password ??= login.password;
    const db = url.pathname.slice(1);
    if (db) {
      if (!/^\d+$/.test(db)) throw read.error("the path of url must be a database number");
      connection.db = Number(db);
    }
  }
  if (connection.username && !connection.password) throw read.error("username needs a password");
  return {
    connection,
    tls: read.tlsForScheme(secure, "a rediss:// url"),
    stream: parseTopicTemplate(
      read.text("stream") ?? DEFAULT_STREAM,
      `${LABEL}: stream`,
      REDIS_KEY
    ),
    maxLength: read.integer("maxLength", DEFAULT_MAX_LENGTH, 0, Number.MAX_SAFE_INTEGER),
    pipelineSize: read.integer("pipelineSize", DEFAULT_PIPELINE_SIZE, 1, 10_000),
    connectTimeoutMs: read.milliseconds("connectTimeoutMs", 5_000),
    publishTimeoutMs: read.milliseconds("publishTimeoutMs", 5_000),
    reconnectPeriodMs: read.integer("reconnectPeriodMs", 1_000, 0, 3_600_000),
    ...read.payload(),
    ...read.batch(),
  };
}

/**
 * A type of its own instead of a mode of the `redis` sink: only one sink per type
 * can be active, so this way Pub/Sub and Streams can run side by side.
 */
export class RedisStreamsSink implements DataSink {
  readonly type = "redis_streams";
  readonly name = "Redis Streams";
  readonly configSchema: ConfigField[] = [
    {
      name: "url",
      label: "URL",
      type: "string",
      placeholder: "redis://localhost:6379",
      description: "redis:// or rediss:// (TLS). Takes the place of host, port and db.",
    },
    { name: "host", label: "Host", type: "string", default: "localhost" },
    { name: "port", label: "Port", type: "number", default: 6379 },
    { name: "username", label: "Username", type: "string" },
    { name: "password", label: "Password", type: "password" },
    { name: "db", label: "Database", type: "number", default: 0, advanced: "connection" },
    {
      name: "stream",
      label: "Stream",
      type: "string",
      default: DEFAULT_STREAM,
      placeholder: "moveet:vehicles:{id} or moveet:fleets:{fleetId|unassigned}",
      description: PLACEHOLDER_HELP,
    },
    {
      name: "maxLength",
      advanced: "delivery",
      label: "Max Stream Length",
      type: "number",
      default: DEFAULT_MAX_LENGTH,
      description:
        "Oldest entries of each stream are removed beyond about this many (0 = keep everything).",
    },
    ...PAYLOAD_FIELDS,
    ...BATCH_FIELDS,
    {
      name: "pipelineSize",
      advanced: "delivery",
      label: "Pipeline Size",
      type: "number",
      default: DEFAULT_PIPELINE_SIZE,
      description: "Entries sent to the server in one go.",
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
      label: "Publish Timeout (ms)",
      type: "number",
      default: 5000,
      advanced: "delivery",
    },
    RECONNECT_FIELD,
    ...TLS_FIELDS,
  ];

  private config: RedisStreamsConfig | null = null;
  private client: Redis | null = null;
  private lastError: string | null = null;

  validateConfig(config: PluginConfig): string[] {
    return configProblems(() => parseConfig(config));
  }

  async connect(raw: PluginConfig): Promise<void> {
    const config = parseConfig(raw);
    let connected = false;
    const client = new Redis({
      ...config.connection,
      ...(config.tls
        ? { tls: { servername: config.connection.host, ...tlsOptions(config.tls, LABEL) } }
        : {}),
      lazyConnect: true,
      connectTimeout: config.connectTimeoutMs,
      commandTimeout: config.publishTimeoutMs,
      // Nothing is kept while Redis is away: a failed entry was reported as
      // failed, and sending it again is the job of the adapter's outbox.
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
      retryStrategy: (times) =>
        connected && config.reconnectPeriodMs > 0
          ? Math.min(config.reconnectPeriodMs * 2 ** (times - 1), MAX_RECONNECT_DELAY_MS)
          : null,
    });
    client.on("error", (err: Error) => {
      this.lastError = errorText(err);
      logger.warn({ err: this.lastError }, "Redis connection error");
    });
    client.on("ready", () => {
      this.lastError = null;
    });
    try {
      await within(client.connect(), config.connectTimeoutMs, "no answer");
    } catch (err) {
      client.disconnect();
      // ioredis rejects with "Connection is closed."; the cause came as an event.
      throw new Error(`${LABEL}: cannot connect: ${this.lastError ?? errorText(err)}`);
    }
    connected = true;
    this.config = config;
    this.client = client;
  }

  async disconnect(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.config = null;
    if (!client) return;
    try {
      await within(client.quit(), CLOSE_TIMEOUT_MS, "no answer");
    } catch (err) {
      logger.debug({ err: errorText(err) }, "Redis quit failed");
      client.disconnect();
    }
  }

  async publishUpdates(updates: VehicleUpdate[]): Promise<SinkPublishResult> {
    const { client, config } = this;
    if (!client || !config) throw new Error(`${LABEL} not connected`);
    if (client.status !== "ready") {
      throw new Error(`${LABEL} not connected${this.lastError ? ` (${this.lastError})` : ""}`);
    }
    const plan = planMessages(updates, config, (context) => config.stream.render(context));
    const outcomes: Array<string | undefined> = [];
    // One pipeline after the other keeps the entries of a stream in order.
    for (const part of chunk(plan.messages, config.pipelineSize)) {
      outcomes.push(...(await this.append(client, config, part)));
    }
    return publishResult(LABEL, logger, plan, outcomes);
  }

  private async append(
    client: Redis,
    config: RedisStreamsConfig,
    messages: OutgoingMessage[]
  ): Promise<Array<string | undefined>> {
    const pipeline = client.pipeline();
    for (const { target, payload, itemId } of messages) {
      const fields = config.batchMode ? ["data", payload] : ["id", itemId, "data", payload];
      if (config.maxLength > 0) {
        pipeline.xadd(target, "MAXLEN", "~", config.maxLength, "*", ...fields);
      } else {
        pipeline.xadd(target, "*", ...fields);
      }
    }
    try {
      const replies = (await pipeline.exec()) ?? [];
      return messages.map((_, i) => {
        const [error] = replies[i] ?? [new Error("no reply")];
        return error ? errorText(error) : undefined;
      });
    } catch (err) {
      return messages.map(() => errorText(err));
    }
  }

  async healthCheck(): Promise<HealthCheckResult> {
    if (!this.client) return { healthy: false, message: "not connected" };
    if (this.client.status !== "ready") {
      return { healthy: false, message: this.lastError ?? "not connected" };
    }
    const start = Date.now();
    try {
      await this.client.ping();
      return { healthy: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { healthy: false, message: errorText(err), latencyMs: Date.now() - start };
    }
  }
}
