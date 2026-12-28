import { randomUUID } from "node:crypto";
import { type ChannelModel, type ConfirmChannel, connect, type Options } from "amqplib";
import type { VehicleUpdate } from "../../types";
import { createLogger } from "../../utils/logger";
import { configProblems } from "../coerce";
import { AMQP_ROUTING_KEY, parseTopicTemplate, type TopicTemplate } from "../format/topic";
import type {
  ConfigField,
  DataSink,
  HealthCheckResult,
  PluginConfig,
  PublishContext,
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
  sendWithLimit,
  TLS_FIELDS,
  type TlsSettings,
  tlsOptions,
  within,
} from "./common";
import { errorText } from "./mqtt-connection";
import { type Link, RECONNECT_FIELD, Reconnecting } from "./reconnecting";

const logger = createLogger("RabbitMqSink");

const LABEL = "RabbitMQ sink";
const DEFAULT_EXCHANGE = "moveet.vehicles";
const DEFAULT_ROUTING_KEY = "vehicles.{id}.position";
const DEFAULT_BATCH_ROUTING_KEY = "vehicles.positions";
const DEFAULT_MAX_INFLIGHT = 500;
const EXCHANGE_TYPES = ["topic", "direct", "fanout"];
const CLOSE_TIMEOUT_MS = 2_000;
const HEALTH_CHECK_TIMEOUT_MS = 3_000;

interface RabbitMqConfig extends PayloadSettings, BatchSettings {
  server: Options.Connect;
  tls: TlsSettings | null;
  exchange: string;
  exchangeType: string;
  declareExchange: boolean;
  durable: boolean;
  routingKey: TopicTemplate;
  persistent: boolean;
  mandatory: boolean;
  maxInflight: number;
  connectTimeoutMs: number;
  publishTimeoutMs: number;
  reconnectPeriodMs: number;
}

function parseConfig(raw: PluginConfig): RabbitMqConfig {
  const read = new ConfigReader(LABEL, raw);
  const rawUrl = read.text("url");
  if (!rawUrl) throw read.error("url is required");
  const url = read.url("url", rawUrl, ["amqp:", "amqps:"]);
  const secure = url.protocol === "amqps:";
  const login = read.urlLogin("url", url);
  const username = read.text("username") ?? login.username;
  const password = read.text("password") ?? login.password;
  if (Boolean(username) !== Boolean(password)) {
    throw read.error("username and password must be set together");
  }
  const exchange = read.text("exchange") ?? DEFAULT_EXCHANGE;
  if (Buffer.byteLength(exchange) > 255) throw read.error("exchange is longer than 255 bytes");
  const exchangeType = (read.text("exchangeType") ?? "topic").toLowerCase();
  if (!EXCHANGE_TYPES.includes(exchangeType)) {
    throw read.error(`exchangeType must be one of ${EXCHANGE_TYPES.join(", ")}`);
  }
  const vhost = read.text("vhost");
  const batch = read.batch();
  const routingKey =
    read.text("routingKey") ?? (batch.batchMode ? DEFAULT_BATCH_ROUTING_KEY : DEFAULT_ROUTING_KEY);
  return {
    server: {
      protocol: secure ? "amqps" : "amqp",
      hostname: url.hostname.replace(/^\[|\]$/g, ""),
      port: url.port ? Number(url.port) : secure ? 5671 : 5672,
      ...(username ? { username, password } : {}),
      // amqplib percent-decodes the virtual host in this form too.
      vhost: vhost === undefined ? url.pathname.slice(1) || "/" : encodeURIComponent(vhost),
      heartbeat: read.integer("heartbeatSeconds", 30, 0, 65_535),
    },
    tls: read.tlsForScheme(secure, "an amqps:// url"),
    exchange,
    exchangeType,
    declareExchange: read.boolean("declareExchange", true),
    durable: read.boolean("durable", true),
    routingKey: parseTopicTemplate(routingKey, `${LABEL}: routingKey`, AMQP_ROUTING_KEY),
    persistent: read.boolean("persistent", true),
    mandatory: read.boolean("mandatory", false),
    maxInflight: read.integer("maxInflight", DEFAULT_MAX_INFLIGHT, 1, 65_535),
    connectTimeoutMs: read.milliseconds("connectTimeoutMs", 5_000),
    publishTimeoutMs: read.milliseconds("publishTimeoutMs", 5_000),
    reconnectPeriodMs: read.integer("reconnectPeriodMs", 1_000, 0, 3_600_000),
    ...read.payload(),
    ...batch,
  };
}

/** One connection with one confirm channel. */
class RabbitMqLink implements Link {
  readonly lost: Promise<string>;
  private lostReason: string | null = null;
  private resolveLost: (reason: string) => void = () => {};
  private lastError: string | null = null;
  private blocked: string | null = null;
  private channel!: ConfirmChannel;
  /** Set while the socket is behind; settles when it has caught up or has ended. */
  private draining: Promise<unknown> | null = null;
  /** Message ids the broker sent back because no queue is bound for them. */
  private readonly returned = new Map<string, string>();

  static async open(config: RabbitMqConfig, signal: AbortSignal): Promise<RabbitMqLink> {
    const model = await connect(config.server, {
      ...(config.tls ? tlsOptions(config.tls, LABEL) : {}),
      timeout: config.connectTimeoutMs,
      noDelay: true,
      clientProperties: { connection_name: "moveet-adapter" },
    });
    const link = new RabbitMqLink(model);
    const abort = () => link.drop("connection attempt cancelled");
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      await link.prepare(config);
      return link;
    } catch (err) {
      link.drop(errorText(err));
      throw err;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  private constructor(private readonly model: ChannelModel) {
    this.lost = new Promise((resolve) => {
      this.resolveLost = resolve;
    });
    model.on("error", (err: Error) => {
      this.lastError = errorText(err);
    });
    model.on("close", (err?: Error) =>
      this.drop(err ? errorText(err) : (this.lastError ?? "the connection was closed"))
    );
    model.on("blocked", (reason: string) => {
      this.blocked = reason || "resource alarm";
      logger.warn({ reason: this.blocked }, "RabbitMQ blocks publishers");
    });
    model.on("unblocked", () => {
      this.blocked = null;
    });
  }

  private async prepare(config: RabbitMqConfig): Promise<void> {
    const channel = await this.model.createConfirmChannel();
    this.channel = channel;
    channel.on("error", (err: Error) => {
      this.lastError = errorText(err);
    });
    // The broker closes the channel when, for example, the exchange was deleted.
    // It also closes when the connection ends, and then the connection's own reason,
    // announced right after this event, says more.
    channel.on("close", () =>
      queueMicrotask(() => this.drop(this.lastError ?? "the channel was closed"))
    );
    channel.on("return", ({ fields, properties }) => {
      const text = (fields as { replyText?: string }).replyText;
      this.returned.set(String(properties.messageId), text ?? "unroutable");
    });
    if (config.declareExchange) {
      const { durable } = config;
      await channel.assertExchange(config.exchange, config.exchangeType, { durable });
    } else {
      await channel.checkExchange(config.exchange);
    }
  }

  /** Resolves once the broker has confirmed the message. */
  async publish(
    exchange: string,
    message: OutgoingMessage,
    options: Options.Publish
  ): Promise<void> {
    while (this.draining && !this.lostReason) await this.draining;
    if (this.lostReason) throw new Error(this.lostReason);
    if (this.blocked) throw new Error(`the broker blocks publishers: ${this.blocked}`);
    const messageId = randomUUID();
    const confirmed = new Promise<void>((resolve, reject) => {
      const content = Buffer.from(message.payload);
      const writable = this.channel.publish(
        exchange,
        message.target,
        content,
        { ...options, messageId },
        (err) => {
          // Later, so that a lost connection is reported with its reason.
          if (err) setImmediate(() => reject(new Error(errorText(err))));
          else resolve();
        }
      );
      if (!writable) this.waitForDrain();
    });
    await Promise.race([
      confirmed,
      this.lost.then((reason) => {
        throw new Error(reason);
      }),
    ]);
    // With "mandatory" the broker returns the message first, then confirms it.
    const reason = this.returned.get(messageId);
    if (reason === undefined) return;
    this.returned.delete(messageId);
    throw new Error(`no queue is bound for routing key "${message.target}" (${reason})`);
  }

  private waitForDrain(): void {
    this.draining ??= Promise.race([
      new Promise((resolve) => this.channel.once("drain", () => resolve(undefined))),
      this.lost,
    ]).then(() => {
      this.draining = null;
    });
  }

  /** Opening and closing a channel is a round trip that needs no permission. */
  async ping(): Promise<void> {
    if (this.blocked) throw new Error(`the broker blocks publishers: ${this.blocked}`);
    const probe = async () => (await this.model.createChannel()).close();
    await within(probe(), HEALTH_CHECK_TIMEOUT_MS, "no answer from the broker");
  }

  /** End the connection at once. Unconfirmed messages are rejected with `reason`. */
  drop(reason: string): void {
    if (this.lostReason) return;
    this.lostReason = reason;
    this.resolveLost(reason);
    // amqplib offers no way to cut a connection whose broker no longer answers.
    const { stream } = this.model.connection as unknown as {
      stream?: { destroyed: boolean; destroy(err: Error): void };
    };
    if (stream && !stream.destroyed) stream.destroy(new Error(reason));
  }

  async close(): Promise<void> {
    const finish = async () => {
      await this.channel.waitForConfirms();
      await this.model.close();
    };
    await within(finish(), CLOSE_TIMEOUT_MS, "not closed").catch(() => {});
    this.drop("the sink was disconnected");
  }
}

export class RabbitMqSink implements DataSink {
  readonly type = "rabbitmq";
  readonly name = "RabbitMQ";
  readonly configSchema: ConfigField[] = [
    {
      name: "url",
      label: "Broker URL",
      type: "string",
      required: true,
      placeholder: "amqp://localhost:5672/vhost",
      description: "amqp:// or amqps:// (TLS), optionally with a virtual host.",
    },
    {
      name: "username",
      label: "Username",
      type: "string",
      description: "Unset, also in the URL = guest, which RabbitMQ only accepts from localhost.",
    },
    { name: "password", label: "Password", type: "password" },
    {
      name: "vhost",
      label: "Virtual Host",
      type: "string",
      description: "Overrides the one in the URL. Unset = /.",
    },
    { name: "exchange", label: "Exchange", type: "string", default: DEFAULT_EXCHANGE },
    {
      name: "exchangeType",
      label: "Exchange Type",
      type: "select",
      default: "topic",
      options: EXCHANGE_TYPES.map((value) => ({ label: value, value })),
    },
    {
      name: "declareExchange",
      advanced: "delivery",
      label: "Declare Exchange",
      type: "boolean",
      default: true,
      description: "Create the exchange when it is missing. Off = it must exist already.",
    },
    {
      name: "durable",
      advanced: "delivery",
      label: "Durable Exchange",
      type: "boolean",
      default: true,
      description: "The exchange survives a broker restart. Must match an existing exchange.",
    },
    {
      name: "routingKey",
      label: "Routing Key",
      type: "string",
      default: DEFAULT_ROUTING_KEY,
      placeholder: "fleet.{fleetId|unassigned}.vehicle.{id}",
      description: `${PLACEHOLDER_HELP} In batch mode the default becomes ${DEFAULT_BATCH_ROUTING_KEY}.`,
    },
    {
      name: "persistent",
      advanced: "delivery",
      label: "Persistent Messages",
      type: "boolean",
      default: true,
      description: "Messages in durable queues survive a broker restart.",
    },
    {
      name: "mandatory",
      advanced: "delivery",
      label: "Require a Queue",
      type: "boolean",
      default: false,
      description:
        "Report a message as failed when no queue is bound for it. Off = the broker discards it silently.",
    },
    ...PAYLOAD_FIELDS,
    ...BATCH_FIELDS,
    {
      name: "maxInflight",
      advanced: "delivery",
      label: "Max In-flight",
      type: "number",
      default: DEFAULT_MAX_INFLIGHT,
      description: "Messages one publish call sends before the broker has confirmed them.",
    },
    {
      name: "heartbeatSeconds",
      label: "Heartbeat (s)",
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
        "Bound on one publish call. Messages not confirmed by then are reported as failed and the connection is replaced.",
    },
    RECONNECT_FIELD,
    ...TLS_FIELDS,
  ];

  private config: RabbitMqConfig | null = null;
  private links: Reconnecting<RabbitMqLink> | null = null;

  validateConfig(config: PluginConfig): string[] {
    return configProblems(() => parseConfig(config));
  }

  async connect(raw: PluginConfig): Promise<void> {
    const config = parseConfig(raw);
    const links = new Reconnecting<RabbitMqLink>({
      open: (signal) => RabbitMqLink.open(config, signal),
      timeoutMs: config.connectTimeoutMs,
      reconnectPeriodMs: config.reconnectPeriodMs,
      logger,
    });
    try {
      await links.start();
    } catch (err) {
      const { hostname, port } = config.server;
      // amqplib does not pass on why the broker refused to open the virtual host.
      const reason = errorText(err).startsWith("Expected ConnectionOpenOk")
        ? "the broker refused the virtual host (does it exist, and may this user use it?)"
        : errorText(err);
      throw new Error(`${LABEL}: cannot connect to ${hostname}:${port}: ${reason}`);
    }
    this.config = config;
    this.links = links;
  }

  async disconnect(): Promise<void> {
    const links = this.links;
    this.links = null;
    this.config = null;
    await links?.stop();
  }

  async publishUpdates(
    updates: VehicleUpdate[],
    context?: PublishContext
  ): Promise<SinkPublishResult> {
    const { config } = this;
    const link = this.links?.current;
    if (!config || !link) {
      const reason = this.links?.lastError;
      throw new Error(`${LABEL} not connected${reason ? ` (${reason})` : ""}`);
    }
    const plan = planMessages(updates, config, (message) => config.routingKey.render(message));
    const requestId = context?.correlationId;
    const options: Options.Publish = {
      persistent: config.persistent,
      mandatory: config.mandatory,
      contentType: "application/json",
      timestamp: Math.floor(Date.now() / 1000),
      appId: "moveet-adapter",
      ...(requestId ? { headers: { "x-request-id": requestId } } : {}),
    };
    // Replacing the connection is what makes the bound real: an unconfirmed
    // message can then neither pile up in the client nor be sent later.
    const timer = setTimeout(
      () => link.drop(`not confirmed within ${config.publishTimeoutMs}ms`),
      config.publishTimeoutMs
    );
    const outcomes = await sendWithLimit(plan.messages, config.maxInflight, (message) =>
      link.publish(config.exchange, message, options)
    );
    clearTimeout(timer);
    return publishResult(LABEL, logger, plan, outcomes);
  }

  async healthCheck(): Promise<HealthCheckResult> {
    const link = this.links?.current;
    if (!link) return { healthy: false, message: this.links?.lastError ?? "not connected" };
    const start = Date.now();
    try {
      await link.ping();
      return { healthy: true, latencyMs: Date.now() - start };
    } catch (err) {
      return { healthy: false, message: errorText(err), latencyMs: Date.now() - start };
    }
  }
}
