/**
 * Coercions for plugin config values.
 *
 * The shared validator (`validation.ts`) accepts the string spellings that
 * reach a plugin from env vars and form fields: "true"/"false" for a boolean,
 * a JSON string for a `json` field. A plugin that reads such a value with a
 * bare cast passes validation and then misbehaves (`"false"` is truthy, and
 * spreading a string yields one key per character), so plugins read those
 * fields through these helpers.
 */

/** Read a boolean config value, falling back when it is unset or unrecognised. */
export function coerceBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return fallback;
}

/** Parse a `json` config value that may have been supplied as a JSON string. */
export function parseJsonValue(value: unknown, label: string): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    // The parse error quotes the input, which may hold a secret header.
    throw new Error(`${label} is not valid JSON`);
  }
}

/**
 * Read a `json` config value that must be an object (headers, field maps),
 * given either as an object or as a JSON string. Unset yields `{}`.
 */
export function coerceJsonObject<T extends object = Record<string, string>>(
  value: unknown,
  label: string
): T {
  const parsed = parseJsonValue(value, label);
  if (parsed === undefined || parsed === null) return {} as T;
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed as T;
}

/** Run a config parser and return its error, if any, as `validateConfig` wants it. */
export function configProblems(parse: () => unknown): string[] {
  try {
    parse();
    return [];
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
}
