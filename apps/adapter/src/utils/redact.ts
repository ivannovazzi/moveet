import { isDeepStrictEqual } from "node:util";
import { REDACTED_PLACEHOLDER as REDACTED, redactUrlSecrets } from "@moveet/server-kit";
import type { ConfigField, PluginConfig } from "../plugins/types";

/**
 * Redaction of plugin configs for `GET /config`, and the way back.
 *
 * A client reads the redacted config, edits a field and posts the whole object
 * again, so every placeholder this module writes must also be something
 * {@link restoreRedactedConfig} can turn back into the stored value.
 */

const SENSITIVE_NAME_PATTERN = /token|password|passphrase|secret|key|auth|credential|cookie/i;

/** Names the pattern above matches although they hold no secret. */
const NON_SECRET_NAMES = new Set(["keyField", "routingKey", "tlsRejectUnauthorized"]);

const HEADERS_FIELD = /headers$/i;
const URL_FIELD = /(?:url|uri|endpoint)$/i;
const CONNECTION_STRING_FIELD = /connection_?string|dsn/i;
/** Fields that decide where a plugin sends its credentials. */
const DESTINATION_FIELD =
  /(?:url|uri|endpoint)$|^(?:host|port|brokers|servers)$|connection_?string|dsn/i;

/** Headers whose value is safe to show; any other header may carry a credential. */
const SAFE_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "content-type",
  "user-agent",
]);

const AUTH_SCHEME_VALUE = /^(?:bearer|basic)\s+\S/i;

/**
 * Determines whether a config field should be redacted based on:
 * 1. Schema type — fields with type "password" are always sensitive
 * 2. Field name — fields whose name matches common secret patterns
 */
export function isSensitiveField(name: string, schema: ConfigField[]): boolean {
  const field = schema.find((f) => f.name === name);
  if (field?.type === "password") return true;
  return !NON_SECRET_NAMES.has(name) && SENSITIVE_NAME_PATTERN.test(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The object or array a string holds as JSON, or undefined for any other string. */
function parseJsonContainer(value: string): unknown {
  if (!/^\s*[[{]/.test(value)) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** Split `[scheme://]userinfo@rest`; null when the value carries no userinfo. */
function splitUserinfo(value: string): { prefix: string; userinfo: string; rest: string } | null {
  const prefix = value.match(/^\s*[a-z][a-z0-9+.-]*:\/\//i)?.[0] ?? "";
  const body = value.slice(prefix.length);
  // A value that is not a valid URL may hold an unescaped "/" or "#" in the
  // password, so everything up to the last "@" counts as credentials.
  const authority = prefix && URL.canParse(value) ? body.split(/[/?#]/, 1)[0] : body;
  const at = authority.lastIndexOf("@");
  if (at < 0) return null;
  return { prefix, userinfo: body.slice(0, at), rest: body.slice(at + 1) };
}

function redactUrlField(value: string): string {
  const parts = splitUserinfo(value);
  if (!parts) return redactUrlSecrets(value);
  return `${parts.prefix}${REDACTED}@${redactUrlSecrets(parts.rest)}`;
}

function redactString(name: string, value: string): string {
  const parsed = parseJsonContainer(value);
  if (parsed !== undefined) {
    const redacted = redactValue(name, parsed);
    if (typeof redacted === "string") return redacted;
    return isDeepStrictEqual(redacted, parsed) ? value : JSON.stringify(redacted);
  }
  if (HEADERS_FIELD.test(name) || AUTH_SCHEME_VALUE.test(value)) return REDACTED;
  // The "host=... password=..." form has no part that is safe to show.
  if (CONNECTION_STRING_FIELD.test(name) && !value.includes("://")) return REDACTED;
  if (URL_FIELD.test(name) || CONNECTION_STRING_FIELD.test(name)) return redactUrlField(value);
  return redactUrlSecrets(value);
}

function redactValue(name: string, value: unknown, schema: ConfigField[] = []): unknown {
  if (value == null || value === "") return value;
  if (isSensitiveField(name, schema)) return REDACTED;
  if (typeof value === "string") return redactString(name, value);
  if (Array.isArray(value)) {
    return HEADERS_FIELD.test(name) ? REDACTED : value.map((item) => redactValue("", item));
  }
  if (isRecord(value)) {
    const inHeaders = HEADERS_FIELD.test(name);
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        const hide = inHeaders && item != null && !SAFE_HEADERS.has(key.toLowerCase());
        return [key, hide ? REDACTED : redactValue(key, item)];
      })
    );
  }
  return value;
}

/**
 * Returns a copy of `config` with secrets replaced by a redaction marker: fields
 * the plugin's `configSchema` declares as passwords, any key (at any depth) whose
 * name matches a common secret pattern, header values, and credentials embedded
 * in URLs and connection strings.
 */
export function redactConfig(config: PluginConfig, schema: ConfigField[]): PluginConfig {
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => [key, redactValue(key, value, schema)])
  );
}

/** A posted config holds a placeholder that cannot be turned back into a value. */
export class RedactedValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedactedValueError";
  }
}

function holdsPlaceholder(value: unknown): boolean {
  if (typeof value === "string") return value.includes(REDACTED);
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(holdsPlaceholder);
}

/** Put the stored userinfo and query parameters back into an edited URL. */
function restoreUrl(posted: string, stored: string): string {
  let result = posted;
  const parts = splitUserinfo(posted);
  const storedUserinfo = splitUserinfo(stored)?.userinfo;
  if (parts?.userinfo === REDACTED && storedUserinfo !== undefined) {
    result = `${parts.prefix}${storedUserinfo}@${parts.rest}`;
  }
  return result.replace(
    new RegExp(`([?&])([\\w.-]+)=${REDACTED}`, "g"),
    (match, separator: string, param: string) => {
      const pairs = stored.split(/[?&#]/).slice(1);
      const original = pairs.find((pair) => pair.startsWith(`${param}=`));
      return original ? `${separator}${original}` : match;
    }
  );
}

function restoreValue(path: string, posted: unknown, stored: unknown, redacted: unknown): unknown {
  if (!holdsPlaceholder(posted)) return posted;
  if (stored !== undefined && isDeepStrictEqual(posted, redacted)) return stored;

  // A JSON field may be stored as text and posted as an object, or the reverse.
  const storedTree = typeof stored === "string" ? (parseJsonContainer(stored) ?? stored) : stored;
  const redactedTree =
    typeof redacted === "string" ? (parseJsonContainer(redacted) ?? redacted) : redacted;

  if (typeof posted === "string") {
    const postedTree = parseJsonContainer(posted);
    if (postedTree !== undefined) {
      return JSON.stringify(restoreValue(path, postedTree, storedTree, redactedTree));
    }
    const restored = typeof stored === "string" ? restoreUrl(posted, stored) : posted;
    if (!restored.includes(REDACTED)) return restored;
    throw new RedactedValueError(
      `"${path}" holds a redaction placeholder but there is no stored value for it; enter the secret value again`
    );
  }

  const child = (tree: unknown, key: string): unknown =>
    typeof tree === "object" && tree !== null && Object.hasOwn(tree, key)
      ? (tree as Record<string, unknown>)[key]
      : undefined;
  const restoreChild = (key: string, item: unknown): unknown =>
    restoreValue(`${path}.${key}`, item, child(storedTree, key), child(redactedTree, key));

  if (Array.isArray(posted)) return posted.map((item, i) => restoreChild(String(i), item));
  return Object.fromEntries(
    Object.entries(posted as Record<string, unknown>).map(([key, item]) => [
      key,
      restoreChild(key, item),
    ])
  );
}

/** The part of a destination field that decides which server is contacted. */
function destinationOf(name: string, value: unknown, schema: ConfigField[]): string {
  const effective =
    value == null || value === "" ? schema.find((f) => f.name === name)?.default : value;
  if (effective == null) return "";
  const text = String(effective);
  // Connection strings can name the host in a query parameter: compare it all.
  if (CONNECTION_STRING_FIELD.test(name)) return redactString(name, text);
  if (!URL_FIELD.test(name)) return text;
  const { prefix, rest } = splitUserinfo(text) ?? { prefix: "", rest: text };
  const scheme = prefix || (rest.match(/^\s*[a-z][a-z0-9+.-]*:\/\//i)?.[0] ?? "");
  const authority = rest.slice(prefix ? 0 : scheme.length).split(/[/?#]/, 1)[0];
  return `${scheme}${authority}`.trim().toLowerCase();
}

/**
 * Replace the placeholders of a posted config with the values stored for the same
 * plugin, so posting back what `GET /config` returned keeps the real secrets.
 *
 * Two cases are refused instead of guessed: a placeholder with no stored value
 * behind it, and a posted config that points the stored secrets at a different
 * server. The caller has to enter the secret again in both.
 */
export function restoreRedactedConfig(
  posted: PluginConfig,
  stored: PluginConfig | undefined,
  schema: ConfigField[]
): PluginConfig {
  if (!holdsPlaceholder(posted)) return posted;

  if (stored) {
    const names = new Set([...Object.keys(posted), ...Object.keys(stored)]);
    for (const name of names) {
      if (!DESTINATION_FIELD.test(name)) continue;
      const before = destinationOf(name, stored[name], schema);
      if (destinationOf(name, posted[name], schema) !== before) {
        throw new RedactedValueError(
          `"${name}" changed, so the stored secrets were not reused; enter the secret values again`
        );
      }
    }
  }

  const redacted = stored ? redactConfig(stored, schema) : {};
  return Object.fromEntries(
    Object.entries(posted).map(([key, value]) => [
      key,
      restoreValue(key, value, stored?.[key], redacted[key]),
    ])
  );
}

/** Every secret string `redactConfig` hides in `config`, for scrubbing messages. */
export function collectSecrets(config: PluginConfig, schema: ConfigField[]): string[] {
  const secrets: string[] = [];

  const addAll = (value: unknown): void => {
    if (typeof value === "string") {
      secrets.push(value);
      // "Bearer abc": libraries may report the token without its scheme.
      const credential = value.match(/^\S+\s+(\S+)$/)?.[1];
      if (credential) secrets.push(credential);
    } else if (typeof value === "number") {
      secrets.push(String(value));
    } else if (typeof value === "object" && value !== null) {
      Object.values(value).forEach(addAll);
    }
  };

  const walk = (value: unknown, redacted: unknown): void => {
    if (redacted === REDACTED) {
      addAll(value);
    } else if (typeof value === "string" && typeof redacted === "string") {
      if (value === redacted) return;
      const tree = parseJsonContainer(value);
      if (tree !== undefined) {
        walk(tree, parseJsonContainer(redacted));
        return;
      }
      const userinfo = splitUserinfo(value)?.userinfo;
      if (userinfo) secrets.push(userinfo, userinfo.slice(userinfo.indexOf(":") + 1));
      for (const [, param, secret] of value.matchAll(/[?&]([\w.-]+)=([^&#\s]+)/g)) {
        if (redacted.includes(`${param}=${REDACTED}`)) secrets.push(secret);
      }
    } else if (typeof value === "object" && value !== null) {
      for (const [key, item] of Object.entries(value)) {
        walk(item, (redacted as Record<string, unknown> | undefined)?.[key]);
      }
    }
  };

  walk(config, redactConfig(config, schema));
  return secrets;
}
