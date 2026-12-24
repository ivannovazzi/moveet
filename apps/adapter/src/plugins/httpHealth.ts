import { httpFetch, HttpClientError } from "../utils/httpClient";
import type { HealthCheckResult } from "./types";

/** Statuses by which a server says "I am here, but not for HEAD". */
const HEAD_UNSUPPORTED = new Set([405, 501]);

/**
 * Probe an HTTP endpoint with a single bounded HEAD request.
 *
 * Endpoints that only accept POST answer HEAD with 405 (or 501). That still
 * proves the backend is up, so it counts as healthy; reporting it as unhealthy
 * made the sink-reconnect sweep recreate a working sink every 30 seconds.
 */
export async function probeHttp(url: string): Promise<HealthCheckResult> {
  try {
    await httpFetch(url, { method: "HEAD" }, { timeoutMs: 3000, maxRetries: 1 });
    return { healthy: true };
  } catch (err) {
    if (err instanceof HttpClientError && HEAD_UNSUPPORTED.has(err.statusCode ?? 0)) {
      return { healthy: true };
    }
    const message = err instanceof Error ? err.message : String(err);
    return { healthy: false, message };
  }
}
