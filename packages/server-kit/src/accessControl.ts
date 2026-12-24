import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { RequestHandler } from "express";

/**
 * Access control shared by the Moveet HTTP and WebSocket servers: which
 * interface to bind, which browser origins may talk to the server, and an
 * optional API token.
 *
 * CORS on its own only decides whether a page may READ a response. A browser
 * still delivers simple cross-site writes and WebSocket upgrades, so the origin
 * is also checked here, on the server, before a handler runs. Clients that send
 * no Origin (curl, server to server calls, CI jobs) are not browsers and pass.
 */

/** Default bind address: reachable from this machine only. */
export const LOOPBACK_HOST = "127.0.0.1";

/** Origins allowed to call the server, or "*" for any (an explicit opt-out). */
export type AllowedOrigins = readonly string[] | "*";

/** The slice of a logger the guards need. */
export interface GuardLogger {
  warn: (context: Record<string, unknown>, message: string) => void;
}

export interface AccessOptions {
  allowedOrigins: AllowedOrigins;
  /** Required API token; empty or absent turns the check off. */
  token?: string;
  logger?: GuardLogger;
}

/** Methods that must not change state, so a cross-site one is left to CORS. */
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Query parameter that carries the token on a WebSocket upgrade. Browsers cannot
 * set headers there, so it is accepted for upgrades only, never for REST.
 */
export const WS_TOKEN_PARAM = "access_token";

/** Bind address from `HOST`. Blank counts as unset: listening on "" means every interface. */
export function bindHost(value: string | undefined): string {
  return value?.trim() || LOOPBACK_HOST;
}

/** Why a value cannot be used as an API token, or null when it can. */
export function apiTokenError(token: string): string | null {
  return /^[\x21-\x7e]*$/.test(token)
    ? null
    : "must contain only printable ASCII characters and no spaces";
}

/** Parse a comma-separated origin list; "*" alone allows every origin. */
export function parseAllowedOrigins(raw: string): string[] | "*" {
  if (raw.trim() === "*") return "*";
  return raw
    .split(",")
    .map((origin) => origin.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);
}

/** True when the request may proceed: no Origin header, or a listed one. */
export function isOriginAllowed(origin: string | undefined, allowed: AllowedOrigins): boolean {
  if (origin === undefined || allowed === "*") return true;
  return allowed.includes(origin.toLowerCase());
}

/** Constant-time token comparison. Hashing first hides the expected length too. */
export function isTokenValid(presented: string | undefined, expected: string): boolean {
  if (presented === undefined) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(presented), digest(expected));
}

function bearerToken(header: string | undefined): string | undefined {
  return header?.match(/^Bearer +(\S+) *$/i)?.[1];
}

/** Express middleware: 403 for a state-changing request from an unlisted origin. */
export function createOriginGuard(
  options: Pick<AccessOptions, "allowedOrigins" | "logger">
): RequestHandler {
  const { allowedOrigins, logger } = options;
  return function originGuard(req, res, next) {
    const { origin } = req.headers;
    if (SAFE_METHODS.has(req.method) || isOriginAllowed(origin, allowedOrigins)) {
      next();
      return;
    }
    logger?.warn(
      { origin, method: req.method, path: req.path },
      "Rejected a request from an origin that is not in CORS_ORIGINS"
    );
    res.status(403).json({ error: "Origin not allowed" });
  };
}

/**
 * Express middleware: 401 unless the request carries `Authorization: Bearer
 * <token>`. A pass-through when no token is configured. `GET /health` stays open
 * so container and load balancer probes need no secret.
 */
export function createTokenGuard(options: Pick<AccessOptions, "token">): RequestHandler {
  const { token } = options;
  return function tokenGuard(req, res, next) {
    const isProbe = (req.method === "GET" || req.method === "HEAD") && req.path === "/health";
    if (!token || isProbe || isTokenValid(bearerToken(req.headers.authorization), token)) {
      next();
      return;
    }
    res
      .status(401)
      .set("WWW-Authenticate", "Bearer")
      .json({ error: "Missing or invalid API token" });
  };
}

export type UpgradeDecision = { ok: true } | { ok: false; status: 401 | 403; message: string };

function upgradeToken(req: IncomingMessage): string | undefined {
  const fromHeader = bearerToken(req.headers.authorization);
  if (fromHeader !== undefined) return fromHeader;
  const query = req.url?.split("?", 2)[1];
  return new URLSearchParams(query ?? "").get(WS_TOKEN_PARAM) ?? undefined;
}

/** Origin and token check for a WebSocket upgrade, which CORS does not cover. */
export function authorizeUpgrade(req: IncomingMessage, options: AccessOptions): UpgradeDecision {
  if (!isOriginAllowed(req.headers.origin, options.allowedOrigins)) {
    return { ok: false, status: 403, message: "Origin not allowed" };
  }
  if (options.token && !isTokenValid(upgradeToken(req), options.token)) {
    return { ok: false, status: 401, message: "Missing or invalid API token" };
  }
  return { ok: true };
}

/** {@link authorizeUpgrade} in the shape of the `ws` server's `verifyClient` option. */
export function createUpgradeVerifier(options: AccessOptions) {
  return function verifyClient(
    info: { req: IncomingMessage },
    callback: (accepted: boolean, code?: number, message?: string) => void
  ): void {
    const decision = authorizeUpgrade(info.req, options);
    if (decision.ok) {
      callback(true);
      return;
    }
    options.logger?.warn(
      { origin: info.req.headers.origin, status: decision.status },
      `Rejected a WebSocket upgrade: ${decision.message}`
    );
    callback(false, decision.status, decision.message);
  };
}
