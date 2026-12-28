import { jetstream, type JetStreamClient } from "@nats-io/jetstream";
import {
  connect,
  credsAuthenticator,
  headers,
  type MsgHdrs,
  type NatsConnection,
  type NodeConnectionOptions,
  PermissionViolationError,
  TimeoutError,
} from "@nats-io/transport-node";
import type { VehicleUpdate } from "../../types";
import { createLogger } from "../../utils/logger";
import { configProblems } from "../coerce";
import { NATS_SUBJECT, parseTopicTemplate, type TopicTemplate } from "../format/topic";
import { readCertMaterial } from "../tls";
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

const logger = createLogger("NatsSink");

const LABEL = "NATS sink";
const DEFAULT_SUBJECT = "moveet.vehicles.{id}.position";
const DEFAULT_BATCH_SUBJECT = "moveet.vehicles.positions";
const DEFAULT_MAX_INFLIGHT = 500;
const CLOSE_TIMEOUT_MS = 2_000;
const HEALTH_CHECK_TIMEOUT_MS = 3_000;

interface NatsConfig extends PayloadSettings, BatchSettings {
  servers: string[];
  tls: TlsSettings | null;
  username?: string;
  password?: string;
  token?: string;
  credentials?: string;
  subject: TopicTemplate;
  jetStream: boolean;
  maxInflight: number;
  connectTimeoutMs: number;
  publishTimeoutMs: number;
  reconnectPeriodMs: number;
}

function parseConfig(raw: PluginConfig): NatsConfig {
  const read = new ConfigReader(LABEL, raw);
  let secure = false;
  const servers = (read.text("servers") ?? "")
    .split(",")
    .map((server) => server.trim())
    .filter(Boolean)
    .map((server) => {
      const url = read.url("servers", server.includes("://") ? server : `nats://${server}`, [
        "nats:",
        "tls:",
      ]);
      if (url.username || url.password) {
        throw read.error("put credentials in their own fields, not in servers");
      }
      if (url.protocol === "tls:") secure = true;
      return `${url.hostname}:${url.port || 4222}`;
    });
  if (servers.length === 0) throw read.error("servers is required");

  const username = read.text("username");
  const password = read.text("password");
  const token = read.text("token");
  const credentials = read.text("credentials");
  if (Boolean(username) !== Boolean(password)) {
    throw read.error("username and password must be set together");
  }
  if ([username, token, credentials].filter(Boolean).length > 1) {
    throw read.error("use only one of username and password, token, or credentials");
  }
  const batch = read.batch();
  const subject =
    read.text("subject") ?? (batch.batchMode ? DEFAULT_BATCH_SUBJECT : DEFAULT_SUBJECT);
  return {
    servers,
    // With any TLS setting the client refuses a server without TLS.
    tls: read.tls() ?? (secure ? read.tlsDefaults() : null),
    username,
    password,
    token,
    credentials,
    subject: parseTopicTemplate(subject, `${LABEL}: subject`, NATS_SUBJECT),
    jetStream: read.boolean("jetStream", false),
    maxInflight: read.integer("maxInflight", DEFAULT_MAX_INFLIGHT, 1, 65_535),
    connectTimeoutMs: read.milliseconds("connectTimeoutMs", 5_000),
    publishTimeoutMs: read.milliseconds("publishTimeoutMs", 5_000),
    reconnectPeriodMs: read.integer("reconnectPeriodMs", 1_000, 0, 3_600_000),
    ...read.payload(),
    ...batch,
  };
}

function connectionOptions(config: NatsConfig): NodeConnectionOptions {
  return {
    servers: config.servers,
    name: "moveet-adapter",
    timeout: config.connectTimeoutMs,
    // Each NatsLink is used once; see the Reconnecting class.
    reconnect: false,
    ...(config.username ? { user: config.username, pass: config.password } : {}),
    ...(config.token ? { token: config.token } : {}),
    ...(config.credentials
      ? {
          authenticator: credsAuthenticator(
            new TextEncoder().encode(readCertMaterial(config.credentials, `${LABEL}: credentials`))
          ),
        }
      : {}),
    ...(config.tls ? { tls: tlsOptions(config.tls, LABEL) } : {}),
  };
}

/** One connection to a NATS server. */
class NatsLink implements Link {
  readonly lost: Promise<string>;
  private readonly jetStream: JetStreamClient;
  private lastError: string | null = null;
  /** Publish calls in progress, told when the server refuses a subject. */
  private readonly refusals = new Set<Map<string, string>>();

  static async open(config: NatsConfig): Promise<NatsLink> {
    return new NatsLink(await connect(connectionOptions(config)));
  }

  private constructor(private readonly connection: NatsConnection) {
    this.jetStream = jetstream(connection);
    this.lost = connection
      .closed()
      .then((err) => (err ? errorText(err) : (this.lastError ?? "the connection was closed")));
    void this.watch();
  }

  /** The server reports a refused publish on the side, not as a reply. */
  private async watch(): Promise<void> {
    for await (const status of this.connection.status()) {
      if (status.type !== "error") continue;
      this.lastError = errorText(status.error);
      const { error } = status;
      if (error instanceof PermissionViolationError && error.operation === "publish") {
        for (const refused of this.refusals) refused.set(error.subject, errorText(error));
      }
    }
  }

  /** Core NATS: send everything, then a round trip that proves the server has read it. */
  async publish(
    messages: OutgoingMessage[],
    options: { headers?: MsgHdrs },
    timeoutMs: number
  ): Promise<Array<string | undefined>> {
    const refused = new Map<string, string>();
    this.refusals.add(refused);
    try {
      const outcomes = messages.map(({ target, payload }) => {
        try {
          this.connection.publish(target, payload, options);
          return undefined;
        } catch (err) {
          // For example a payload above the server's limit.
          return errorText(err);
        }
      });
      let failure: string | undefined;
      try {
        await within(this.connection.flush(), timeoutMs, "not confirmed");
        // Refusals arrive before the reply but reach watch() a little later.
        await new Promise((resolve) => setImmediate(resolve));
      } catch (err) {
        failure = errorText(err);
        // What is still unsent must not go out after it was reported as failed.
        if (!this.connection.isClosed()) void this.connection.close();
      }
      return messages.map(({ target }, i) => outcomes[i] ?? failure ?? refused.get(target));
    } finally {
      this.refusals.delete(refused);
    }
  }

  /** JetStream: each message is confirmed once a stream has stored it. */
  async store(
    messages: OutgoingMessage[],
    options: { headers?: MsgHdrs },
    timeoutMs: number,
    maxInflight: number
  ): Promise<Array<string | undefined>> {
    const deadline = Date.now() + timeoutMs;
    return sendWithLimit(messages, maxInflight, async ({ target, payload }) => {
      const timeout = deadline - Date.now();
      if (timeout <= 0) throw new Error(`not sent within ${timeoutMs}ms`);
      await Promise.race([
        this.jetStream.publish(target, payload, { ...options, timeout }).catch((err) => {
          if (err instanceof Error && /no responders/i.test(`${err.message} ${err.cause}`)) {
            throw new Error(`no JetStream stream stores the subject "${target}"`);
          }
          if (err instanceof TimeoutError) {
            throw new Error(`not confirmed within ${timeoutMs}ms`);
          }
          throw err;
        }),
        this.lost.then((reason) => {
          throw new Error(reason);
        }),
      ]);
    });
  }

  async ping(): Promise<void> {
    await within(this.connection.rtt(), HEALTH_CHECK_TIMEOUT_MS, "no answer from the server");
  }

  async close(): Promise<void> {
    await within(this.connection.drain(), CLOSE_TIMEOUT_MS, "not closed").catch(() => {});
    if (!this.connection.isClosed()) await this.connection.close();
  }
}

export class NatsSink implements DataSink {
  readonly type = "nats";
  readonly name = "NATS";
  readonly configSchema: ConfigField[] = [
    {
      name: "servers",
      label: "Servers",
      type: "string",
      required: true,
      placeholder: "nats://localhost:4222,nats://other:4222",
      description:
        "Comma-separated. tls:// requires TLS. Credentials go in the fields below, not in here.",
    },
    { name: "username", label: "Username", type: "string" },
    { name: "password", label: "Password", type: "password" },
    { name: "token", label: "Token", type: "password" },
    {
      name: "credentials",
      label: "Credentials File",
      type: "password",
      placeholder: "/certs/moveet.creds (path) or its content",
      description: "A .creds file with a user JWT and its key.",
    },
    {
      name: "subject",
      label: "Subject",
      type: "string",
      default: DEFAULT_SUBJECT,
      placeholder: "fleet.{fleetId|unassigned}.vehicle.{id}",
      description: `${PLACEHOLDER_HELP} In batch mode the default becomes ${DEFAULT_BATCH_SUBJECT}.`,
    },
    {
      name: "jetStream",
      label: "JetStream",
      type: "boolean",
      default: false,
      description:
        "Wait until a stream has stored each message. The stream must exist and cover the subjects.",
    },
    {
      name: "maxInflight",
      advanced: "delivery",
      label: "Max In-flight",
      type: "number",
      default: DEFAULT_MAX_INFLIGHT,
      description:
        "JetStream only: messages one publish call sends before the server has confirmed them.",
    },
    ...PAYLOAD_FIELDS,
    ...BATCH_FIELDS,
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

  private config: NatsConfig | null = null;
  private links: Reconnecting<NatsLink> | null = null;

  validateConfig(config: PluginConfig): string[] {
    return configProblems(() => parseConfig(config));
  }

  async connect(raw: PluginConfig): Promise<void> {
    const config = parseConfig(raw);
    const links = new Reconnecting<NatsLink>({
      open: () => NatsLink.open(config),
      timeoutMs: config.connectTimeoutMs,
      reconnectPeriodMs: config.reconnectPeriodMs,
      logger,
    });
    try {
      await links.start();
    } catch (err) {
      throw new Error(
        `${LABEL}: cannot connect to ${config.servers.join(", ")}: ${errorText(err)}`
      );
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
    const plan = planMessages(updates, config, (message) => config.subject.render(message));
    const options: { headers?: MsgHdrs } = {};
    if (context?.correlationId) {
      options.headers = headers();
      options.headers.set("x-request-id", context.correlationId);
    }
    const { publishTimeoutMs, maxInflight } = config;
    const outcomes = config.jetStream
      ? await link.store(plan.messages, options, publishTimeoutMs, maxInflight)
      : await link.publish(plan.messages, options, publishTimeoutMs);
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
