import { isSafePath } from "../utils";
import { resolvePath } from "./template";

/**
 * MQTT-style topic templates: `fleet/{fleetId}/vehicle/{id}/position`.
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
const UNSAFE_IN_LEVEL = /[%/+#$\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/gu;
const CONTROL = /[\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}]/u;

export interface TopicTemplate {
  /** Resolve every placeholder. Throws when one has neither value nor fallback. */
  render(context: object): string;
}

/**
 * Percent-encode the characters that are special in a topic (separator,
 * wildcards, the `$` prefix) or that brokers refuse (control characters).
 * `%` is encoded too, so two different values never yield the same topic.
 */
export function encodeTopicValue(value: string): string {
  return value.replace(UNSAFE_IN_LEVEL, (ch) =>
    // A lone surrogate has no UTF-8 form, so it cannot be percent-encoded.
    /\p{Cs}/u.test(ch) ? "\ufffd" : encodeURIComponent(ch)
  );
}

/** Check a literal topic name to publish to. Throws with a `label`ed reason. */
export function validateTopicName(topic: string, label = "topic"): void {
  if (topic.trim() === "") throw new Error(`${label} must not be empty`);
  if (/[+#]/.test(topic)) throw new Error(`${label} must not contain the wildcards + or #`);
  if (topic.startsWith("$")) throw new Error(`${label} must not start with $ (reserved)`);
  if (CONTROL.test(topic)) throw new Error(`${label} must not contain control characters`);
  if (/[{}]/.test(topic)) throw new Error(`${label} has an unmatched or unsupported brace`);
  if (Buffer.byteLength(topic) > MAX_TOPIC_BYTES) {
    throw new Error(`${label} is longer than ${MAX_TOPIC_BYTES} bytes`);
  }
}

/**
 * Parse a topic template. `{path}` is required, `{path|fallback}` falls back to
 * the given text when the message has no such value.
 */
export function parseTopicTemplate(template: string, label = "topic"): TopicTemplate {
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
  validateTopicName(template.replace(PLACEHOLDER, "x"), label);

  return {
    render(context) {
      const topic = parts
        .map((part) => {
          if (typeof part === "string") return part;
          const value = lookup(context, part.path) ?? part.fallback;
          if (value === undefined) {
            throw new Error(`${label} placeholder {${part.path}} has no value`);
          }
          return encodeTopicValue(value);
        })
        .join("");
      if (Buffer.byteLength(topic) > MAX_TOPIC_BYTES) {
        throw new Error(`${label} is longer than ${MAX_TOPIC_BYTES} bytes`);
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
