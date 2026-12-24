import { REDACTED_PLACEHOLDER, redactUrlSecrets } from "@moveet/server-kit";

/**
 * Secrets this process has been given, so they can be removed from text it does
 * not control: driver errors, health messages and log lines. Drivers quote
 * rejected header values and connection URLs in their errors.
 */
const known = new Set<string>();
let longestFirst: string[] = [];

/** Shorter values would match ordinary words, and mangle the text for nothing. */
const MIN_SECRET_LENGTH = 6;

export function registerSecrets(values: Iterable<string>): void {
  for (const value of values) {
    if (value.length < MIN_SECRET_LENGTH) continue;
    known.add(value);
    // The form the value takes inside a serialized log line.
    known.add(JSON.stringify(value).slice(1, -1));
  }
  longestFirst = [...known].sort((a, b) => b.length - a.length);
}

/** Remove registered secrets and URL credentials from `text`. */
export function scrubSecrets(text: string): string {
  let result = redactUrlSecrets(text);
  for (const secret of longestFirst) {
    if (result.includes(secret)) result = result.replaceAll(secret, () => REDACTED_PLACEHOLDER);
  }
  return result;
}

/** Message of anything thrown, safe to return over HTTP. */
export function safeErrorMessage(err: unknown): string {
  return scrubSecrets(err instanceof Error ? err.message : String(err));
}

/**
 * Where a JSON document is broken. The engine's own message quotes the text
 * around the error, and these documents hold credentials.
 */
export function describeJsonError(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  const position = message.match(/at position \d+(?: \(line \d+ column \d+\))?/)?.[0];
  return position ? `malformed JSON ${position}` : "malformed JSON";
}
