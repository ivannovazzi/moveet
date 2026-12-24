import { readFileSync } from "node:fs";

/**
 * Resolve TLS cert material from config: inline PEM (a string containing
 * `-----BEGIN`) is used verbatim, otherwise the value is treated as a filesystem
 * path and read. Lets docker wire cert paths while tests pass inline PEM.
 *
 * A read failure names the config field, never the value: a mangled inline key
 * would otherwise be echoed back as the "path" that could not be opened.
 */
export function readCertMaterial(value: unknown, label: string): string {
  const s = String(value);
  if (s.includes("-----BEGIN")) return s;
  try {
    return readFileSync(s, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "unreadable";
    throw new Error(`${label} is neither inline PEM nor a readable file (${code})`);
  }
}
