import { isSafePath } from "../utils";
import { resolvePath } from "./template";

/**
 * Topic templates: `fleet/{fleetId}/vehicle/{id}/position`. MQTT rules apply unless
 * another {@link TopicSyntax} is given.
 *
 * Placeholders are dot-paths into the per-message context (see `context.ts`).
 * Values come from vehicle ids and source metadata, which the operator does not
 * control, so each one is encoded to stay inside its own topic level: an id such
 * as `a/b`, `+` or `#` can neither add levels nor act as a wildcard.
 */

/** MQTT limits a topic name to a 16-bit length, in UTF-8 bytes. */
const MAX_TOPIC_BYTES = 65_535;

/** Short names for values that live deeper in the context. */
const ALIASES: Record<string, string> = { fleetId: "metadata.fleetId" };

const PLACEHOLDER = /\{([^{}]*)\}/g;
const PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;
const CONTROL = /[\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/u;

/** What a messaging system accepts as a topic, subject, routing key or stream name. */
export interface TopicSyntax {
  /** Characters to percent-encode in values; must be global and include `%`. */
  unsafe: RegExp;
  maxBytes: number;
  /** Check a literal name. Throws with a `label`ed reason. */
  validate(name: string, label: string): void;
}

const MQTT_TOPIC: TopicSyntax = {
  unsafe: /[%/+#$\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/gu,
  maxBytes: MAX_TOPIC_BYTES,
  validate: validateTopicName,
};

/** Dot-separated routing keys of AMQP 0-9-1, where `*` and `#` are binding wildcards. */
export const AMQP_ROUTING_KEY = dottedSyntax(255);

/** NATS subjects: dot-separated, no spaces, `*` and `>` are wildcards. */
export const NATS_SUBJECT = dottedSyntax(1_024);

/** Redis key names, with `:` as the conventional separator. */
export const REDIS_KEY: TopicSyntax = {
  unsafe: /[%:\s\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/gu,
  maxBytes: 1_024,
  validate: (name, label) => validateName(name, label, 1_024),
};

function dottedSyntax(maxBytes: number): TopicSyntax {
  return {
    unsafe: /[%.*#>$\s\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/gu,
    maxBytes,
    validate(name, label) {
      validateName(name, label, maxBytes);
      if (/[*#>]/.test(name)) throw new Error(`${label} must not contain the wildcards *, # or >`);
      if (/\s/.test(name)) throw new Error(`${label} must not contain spaces`);
      if (name.startsWith("$")) throw new Error(`${label} must not start with $ (reserved)`);
      if (name.split(".").includes("")) {
        throw new Error(`${label} must not have an empty part between dots`);
      }
    },
  };
}

export interface TopicTemplate {
  /** Resolve every placeholder. Throws when one has neither value nor fallback. */
  render(context: object): string;
}

/**
 * Percent-encode the characters that are special in a topic (separator,
 * wildcards, the `$` prefix) or that brokers refuse (control characters).
 * `%` is encoded too, so two different values never yield the same topic.
 */
export function encodeTopicValue(value: string, syntax: TopicSyntax = MQTT_TOPIC): string {
  return value.replace(syntax.unsafe, (ch) =>
    // A lone surrogate has no UTF-8 form, so it cannot be percent-encoded.
    /\p{Cs}/u.test(ch)
      ? "\ufffd"
      : [...Buffer.from(ch)]
          .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`)
          .join("")
  );
}

/** Check a literal topic name to publish to. Throws with a `label`ed reason. */
export function validateTopicName(topic: string, label = "topic"): void {
  validateName(topic, label, MAX_TOPIC_BYTES);
  if (/[+#]/.test(topic)) throw new Error(`${label} must not contain the wildcards + or #`);
  if (topic.startsWith("$")) throw new Error(`${label} must not start with $ (reserved)`);
}

/** The rules every kind of name shares. */
function validateName(name: string, label: string, maxBytes: number): void {
  if (name.trim() === "") throw new Error(`${label} must not be empty`);
  if (CONTROL.test(name)) throw new Error(`${label} must not contain control characters`);
  if (/[{}]/.test(name)) throw new Error(`${label} has an unmatched or unsupported brace`);
  if (Buffer.byteLength(name) > maxBytes) {
    throw new Error(`${label} is longer than ${maxBytes} bytes`);
  }
}

/**
 * Parse a topic template. `{path}` is required, `{path|fallback}` falls back to
 * the given text when the message has no such value.
 */
export function parseTopicTemplate(
  template: string,
  label = "topic",
  syntax: TopicSyntax = MQTT_TOPIC
): TopicTemplate {
  const parts: Array<string | { path: string; fallback?: string }> = [];
  let end = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    const [path, ...rest] = match[1].split("|");
    const fallback = rest.length > 0 ? rest.join("|") : undefined;
    if (!PATH.test(path) || !isSafePath(path) || fallback === "") {
      throw new Error(`${label} has an invalid placeholder "${match[0]}"`);
    }
    parts.push(template.slice(end, match.index), { path, fallback });
    end = match.index + match[0].length;
  }
  parts.push(template.slice(end));
  // Everything outside the placeholders is a literal topic name.
  syntax.validate(template.replace(PLACEHOLDER, "x"), label);

  return {
    render(context) {
      const topic = parts
        .map((part) => {
          if (typeof part === "string") return part;
          const value = lookup(context, part.path) ?? part.fallback;
          if (value === undefined) {
            throw new Error(`${label} placeholder {${part.path}} has no value`);
          }
          return encodeTopicValue(value, syntax);
        })
        .join("");
      if (Buffer.byteLength(topic) > syntax.maxBytes) {
        throw new Error(`${label} is longer than ${syntax.maxBytes} bytes`);
      }
      return topic;
    },
  };
}

function lookup(context: object, path: string): string | undefined {
  const value =
    resolvePath(context, path) ?? (ALIASES[path] ? resolvePath(context, ALIASES[path]) : undefined);
  const scalar =
    typeof value === "string" || typeof value === "number" || typeof value === "boolean";
  return scalar && value !== "" ? String(value) : undefined;
}
