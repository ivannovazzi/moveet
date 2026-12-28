import type { Logger } from "pino";
import type { VehicleUpdate } from "../../types";
import { coerceBoolean } from "../coerce";
import { chunk } from "../format/chunking";
import { expandContexts, type ContextDefaults, type MessageContext } from "../format/context";
import { parsePayloadTemplate, resolveTemplate, type PayloadTemplate } from "../format/template";
import { readCertMaterial } from "../tls";
import type { ConfigField, PluginConfig, SinkItemFailure, SinkPublishResult } from "../types";
import { errorText } from "./mqtt-connection";

/** Settings, messages and results that the message-queue and database sinks share. */

export interface TlsSettings {
  ca?: string;
  cert?: string;
  key?: string;
  passphrase?: string;
  rejectUnauthorized: boolean;
}

export interface PayloadSettings {
  payloadTemplate: PayloadTemplate | null;
  fanOut: string | null;
  defaults: ContextDefaults;
}

export interface BatchSettings {
  batchMode: boolean;
  batchSize: number;
}

/** Reads raw plugin config. Pure, and errors never quote a value that may be secret. */
export class ConfigReader {
  constructor(
    readonly label: string,
    private readonly config: PluginConfig
  ) {}

  text(name: string): string | undefined {
    const value = this.config[name];
    return value === undefined || value === null || value === "" ? undefined : String(value);
  }

  integer(name: string, fallback: number, min: number, max: number): number {
    const raw = this.text(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw this.error(`${name} must be a whole number from ${min} to ${max}`);
    }
    return value;
  }

  boolean(name: string, fallback: boolean): boolean {
    return coerceBoolean(this.config[name], fallback);
  }

  milliseconds(name: string, fallback: number): number {
    return this.integer(name, fallback, 1, 600_000);
  }

  /** A URL with one of the given schemes, such as `amqp:`. */
  url(name: string, value: string, schemes: string[]): URL {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw this.error(`${name} is not a valid URL`);
    }
    if (!schemes.includes(url.protocol)) {
      throw this.error(`${name} must start with ${schemes.map((s) => `${s}//`).join(" or ")}`);
    }
    if (!url.hostname) throw this.error(`${name} has no host`);
    return url;
  }

  /** The login inside a URL, decoded. */
  urlLogin(name: string, url: URL): { username?: string; password?: string } {
    try {
      return {
        username: decodeURIComponent(url.username) || undefined,
        password: decodeURIComponent(url.password) || undefined,
      };
    } catch {
      throw this.error(`${name} holds a login that is not percent-encoded correctly`);
    }
  }

  /** The TLS fields, or null when no certificate field is set. */
  tls(): TlsSettings | null {
    const ca = this.text("tlsCa");
    const cert = this.text("tlsCert");
    const key = this.text("tlsKey");
    if (Boolean(cert) !== Boolean(key)) throw this.error("tlsCert and tlsKey must be set together");
    if (!ca && !cert) return null;
    return { ...this.tlsDefaults(), ca, cert, key };
  }

  /** TLS with the system's certificate authorities. */
  tlsDefaults(): TlsSettings {
    return {
      passphrase: this.text("tlsKeyPassphrase"),
      rejectUnauthorized: this.boolean("tlsRejectUnauthorized", true),
    };
  }

  /** TLS decided by the URL scheme. Certificates with a plain URL are a mistake. */
  tlsForScheme(secure: boolean, scheme: string): TlsSettings | null {
    const tls = this.tls();
    // Connecting anyway would send everything in clear text.
    if (tls && !secure) throw this.error(`TLS options need ${scheme}`);
    return secure ? (tls ?? this.tlsDefaults()) : null;
  }

  payload(): PayloadSettings {
    const altitude = Number(this.text("defaultAltitude") ?? 0);
    const accuracy = Number(this.text("defaultAccuracy") ?? 5);
    return {
      payloadTemplate: parsePayloadTemplate(
        this.config.payloadTemplate,
        `${this.label}: payloadTemplate`
      ),
      fanOut: this.text("fanOut") ?? null,
      defaults: {
        altitude: Number.isFinite(altitude) ? altitude : 0,
        accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 5,
      },
    };
  }

  batch(): BatchSettings {
    return {
      batchMode: this.boolean("batchMode", false),
      batchSize: this.integer("batchSize", 500, 0, 100_000),
    };
  }

  error(reason: string): Error {
    return new Error(`${this.label}: ${reason}`);
  }
}

/** Read the certificate files and shape the result for `tls.connect`. */
export function tlsOptions(tls: TlsSettings, label: string) {
  const read = (name: "ca" | "cert" | "key", field: string) =>
    tls[name] ? { [name]: readCertMaterial(tls[name], `${label}: ${field}`) } : {};
  return {
    ...read("ca", "tlsCa"),
    ...read("cert", "tlsCert"),
    ...read("key", "tlsKey"),
    ...(tls.passphrase ? { passphrase: tls.passphrase } : {}),
    rejectUnauthorized: tls.rejectUnauthorized,
  };
}

export const TLS_FIELDS: ConfigField[] = [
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
];

export const PAYLOAD_FIELDS: ConfigField[] = [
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
      "Optional dot-path to an array. One message per element, reachable as device.*. Missing/empty array = no messages.",
  },
  {
    name: "defaultAltitude",
    advanced: "payload",
    label: "Default Altitude (m)",
    type: "number",
    default: 0,
    description: "Value of the altitude path in templates, for maps without heights.",
  },
  {
    name: "defaultAccuracy",
    advanced: "payload",
    label: "Default Accuracy (m)",
    type: "number",
    default: 5,
    description: "Value of the accuracy path in templates when the update has none.",
  },
];

export const BATCH_FIELDS: ConfigField[] = [
  {
    name: "batchMode",
    advanced: "delivery",
    label: "Batch Mode",
    type: "boolean",
    default: false,
    description: 'Send {"vehicles":[...],"timestamp":...} instead of one message per vehicle.',
  },
  {
    name: "batchSize",
    advanced: "delivery",
    label: "Max Batch Size",
    type: "number",
    default: 500,
    description: "Batch mode only: most vehicles in one message (0 = no limit).",
  },
];

/** What the placeholders of a topic, subject, routing key or stream name mean. */
export const PLACEHOLDER_HELP =
  "Placeholders are dot-paths into the message context: {id}, {type}, {metadata.region}, {device.id}. {fleetId} is short for {metadata.fleetId}. {path|text} falls back to text. Special characters in values are percent-encoded.";

type Body = Record<string, unknown>;

export interface Rendered<T> {
  attempted: number;
  items: Array<{ id: string; value: T }>;
  failures: SinkItemFailure[];
}

/** Render every update (every device with `fanOut`). One that cannot be rendered is a failure. */
export function renderUpdates<T>(
  updates: VehicleUpdate[],
  settings: PayloadSettings,
  render: (context: MessageContext, body: Body) => T
): Rendered<T> {
  const now = Date.now();
  const result: Rendered<T> = { attempted: 0, items: [], failures: [] };
  for (const update of updates) {
    for (const context of expandContexts([update], settings.fanOut, settings.defaults)) {
      result.attempted++;
      try {
        const body = settings.payloadTemplate
          ? resolveTemplate(settings.payloadTemplate, context)
          : {
              ...update,
              timestamp: update.timestamp ?? now,
              ...(context.device === undefined ? {} : { device: context.device }),
            };
        result.items.push({ id: update.id, value: render(context, body) });
      } catch (err) {
        result.failures.push({ itemId: update.id, error: errorText(err) });
      }
    }
  }
  return result;
}

/** One message, and what it stands for in the sink's result. */
export interface OutgoingMessage {
  target: string;
  payload: string;
  itemId: string;
  updates: number;
}

/** Turn updates into messages: one each, or grouped by target in batch mode. */
export function planMessages(
  updates: VehicleUpdate[],
  settings: PayloadSettings & BatchSettings,
  target: (context: MessageContext) => string
): { attempted: number; messages: OutgoingMessage[]; failures: SinkItemFailure[] } {
  const { attempted, items, failures } = renderUpdates(updates, settings, (context, body) => ({
    target: target(context),
    body,
  }));
  if (!settings.batchMode) {
    const messages = items.map(({ id, value }) => ({
      target: value.target,
      payload: JSON.stringify(value.body),
      itemId: id,
      updates: 1,
    }));
    return { attempted, messages, failures };
  }
  const timestamp = new Date().toISOString();
  const messages: OutgoingMessage[] = [];
  for (const [name, group] of Map.groupBy(items, (item) => item.value.target)) {
    for (const part of chunk(group, settings.batchSize)) {
      const vehicles = part.map((item) => item.value.body);
      messages.push({
        target: name,
        payload: JSON.stringify({ vehicles, timestamp }),
        itemId: name,
        updates: part.length,
      });
    }
  }
  return { attempted, messages, failures };
}

/**
 * Send messages in order with at most `limit` unconfirmed at once, and return the
 * outcome of each: undefined, or why it failed.
 */
export async function sendWithLimit<T>(
  messages: T[],
  limit: number,
  send: (message: T) => Promise<unknown>
): Promise<Array<string | undefined>> {
  const outcomes: Array<string | undefined> = new Array(messages.length);
  let next = 0;
  const worker = async () => {
    while (next < messages.length) {
      const index = next++;
      try {
        await send(messages[index]);
      } catch (err) {
        outcomes[index] = errorText(err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, messages.length) }, worker));
  return outcomes;
}

/** Build the publish result. Throws when nothing got through, as the publisher expects. */
export function publishResult(
  label: string,
  logger: Logger,
  plan: { attempted: number; messages: OutgoingMessage[]; failures: SinkItemFailure[] },
  outcomes: Array<string | undefined>
): SinkPublishResult {
  const { attempted, messages } = plan;
  const failures = [...plan.failures];
  let succeeded = 0;
  messages.forEach(({ itemId, updates }, i) => {
    const error = outcomes[i];
    if (error === undefined) succeeded += updates;
    else failures.push({ itemId, error });
  });
  if (failures.length > 0) {
    const summary = `${label}: ${succeeded} of ${attempted} updates delivered. First error: ${failures[0].error}`;
    if (succeeded === 0) throw new Error(summary);
    logger.warn({ attempted, succeeded, failures: failures.length }, summary);
  }
  return { attempted, succeeded, failures };
}

/** Reject after `ms`. The promise itself goes on; the caller stops what is behind it. */
export async function within<T>(promise: Promise<T>, ms: number, reason: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${reason} within ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
