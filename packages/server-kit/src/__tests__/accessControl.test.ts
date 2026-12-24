import { describe, it, expect, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { IncomingMessage } from "node:http";
import {
  apiTokenError,
  authorizeUpgrade,
  bindHost,
  createOriginGuard,
  createTokenGuard,
  createUpgradeVerifier,
  isOriginAllowed,
  isTokenValid,
  parseAllowedOrigins,
} from "../accessControl";

const ALLOWED = ["http://localhost:5012"];

function guardedApp(options: { token?: string; origins?: readonly string[] | "*" } = {}) {
  const logger = { warn: vi.fn() };
  const app = express();
  app.use(createOriginGuard({ allowedOrigins: options.origins ?? ALLOWED, logger }));
  app.use(createTokenGuard({ token: options.token }));
  app.use(express.json());
  app.all(/.*/, (_req, res) => {
    res.json({ reached: true });
  });
  return { app, logger };
}

describe("parseAllowedOrigins", () => {
  it("splits, trims, lower-cases and drops trailing slashes", () => {
    expect(parseAllowedOrigins(" HTTP://A.com/ , http://b.com,, ")).toEqual([
      "http://a.com",
      "http://b.com",
    ]);
  });

  it("keeps the wildcard as an explicit policy", () => {
    expect(parseAllowedOrigins(" * ")).toBe("*");
  });
});

describe("isOriginAllowed", () => {
  it("lets clients that send no Origin through", () => {
    expect(isOriginAllowed(undefined, ALLOWED)).toBe(true);
  });

  it("matches the whole origin, not a prefix", () => {
    expect(isOriginAllowed("http://localhost:5012", ALLOWED)).toBe(true);
    expect(isOriginAllowed("http://localhost:50123", ALLOWED)).toBe(false);
    expect(isOriginAllowed("http://localhost:5012.example.com", ALLOWED)).toBe(false);
    expect(isOriginAllowed("https://localhost:5012", ALLOWED)).toBe(false);
  });

  it("treats the opaque null origin and an empty header as disallowed", () => {
    expect(isOriginAllowed("null", ALLOWED)).toBe(false);
    expect(isOriginAllowed("", ALLOWED)).toBe(false);
  });

  it("allows everything under the wildcard", () => {
    expect(isOriginAllowed("http://anything.example", "*")).toBe(true);
  });
});

describe("isTokenValid", () => {
  it("accepts only the exact token, whatever the length of the guess", () => {
    expect(isTokenValid("s3cret-token", "s3cret-token")).toBe(true);
    expect(isTokenValid("s3cret-toke", "s3cret-token")).toBe(false);
    expect(isTokenValid("s3cret-token-and-more", "s3cret-token")).toBe(false);
    expect(isTokenValid("", "s3cret-token")).toBe(false);
    expect(isTokenValid(undefined, "s3cret-token")).toBe(false);
  });
});

describe("createOriginGuard", () => {
  it.each(["post", "put", "patch", "delete"] as const)(
    "rejects a cross-site %s before the handler runs",
    async (method) => {
      const { app, logger } = guardedApp();
      const res = await request(app)[method]("/start").set("Origin", "http://other.example");
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Origin not allowed" });
      expect(logger.warn).toHaveBeenCalledOnce();
    }
  );

  it("rejects a form-encoded POST, which browsers send without a preflight", async () => {
    const { app } = guardedApp();
    const res = await request(app)
      .post("/start")
      .set("Origin", "http://other.example")
      .type("form")
      .send("a=1");
    expect(res.status).toBe(403);
  });

  it("lets an allowed origin and an origin-less client write", async () => {
    const { app } = guardedApp();
    const allowed = await request(app).post("/start").set("Origin", ALLOWED[0]);
    expect(allowed.status).toBe(200);
    const serverToServer = await request(app).post("/start");
    expect(serverToServer.status).toBe(200);
  });

  it("leaves reads to CORS", async () => {
    const { app } = guardedApp();
    const res = await request(app).get("/status").set("Origin", "http://other.example");
    expect(res.status).toBe(200);
  });
});

describe("createTokenGuard", () => {
  it("is a no-op without a token", async () => {
    const { app } = guardedApp();
    expect((await request(app).get("/vehicles")).status).toBe(200);
  });

  it("requires the bearer token on reads and writes", async () => {
    const { app } = guardedApp({ token: "s3cret-token" });
    const missing = await request(app).get("/vehicles");
    expect(missing.status).toBe(401);
    expect(missing.headers["www-authenticate"]).toBe("Bearer");
    expect(missing.body).toEqual({ error: "Missing or invalid API token" });

    const wrong = await request(app).post("/start").set("Authorization", "Bearer nope");
    expect(wrong.status).toBe(401);

    const ok = await request(app).post("/start").set("Authorization", "bearer s3cret-token");
    expect(ok.status).toBe(200);
  });

  it("does not take the token from the query string on REST", async () => {
    const { app } = guardedApp({ token: "s3cret-token" });
    const res = await request(app).get("/vehicles?access_token=s3cret-token");
    expect(res.status).toBe(401);
  });

  it("keeps GET /health open for probes, and nothing else under that path", async () => {
    const { app } = guardedApp({ token: "s3cret-token" });
    expect((await request(app).get("/health")).status).toBe(200);
    expect((await request(app).post("/health")).status).toBe(401);
    expect((await request(app).get("/health/x")).status).toBe(401);
  });
});

describe("authorizeUpgrade", () => {
  const upgrade = (headers: Record<string, string> = {}, url = "/") =>
    ({ headers, url }) as unknown as IncomingMessage;

  it("rejects a disallowed browser origin and accepts a client without one", () => {
    const access = { allowedOrigins: ALLOWED };
    expect(authorizeUpgrade(upgrade({ origin: "http://other.example" }), access)).toEqual({
      ok: false,
      status: 403,
      message: "Origin not allowed",
    });
    expect(authorizeUpgrade(upgrade({ origin: ALLOWED[0] }), access)).toEqual({ ok: true });
    expect(authorizeUpgrade(upgrade(), access)).toEqual({ ok: true });
  });

  it("takes the token from the header or, for browsers, the query string", () => {
    const access = { allowedOrigins: ALLOWED, token: "s3cret+token" };
    expect(authorizeUpgrade(upgrade(), access)).toMatchObject({ ok: false, status: 401 });
    expect(authorizeUpgrade(upgrade({ authorization: "Bearer s3cret+token" }), access).ok).toBe(
      true
    );
    expect(authorizeUpgrade(upgrade({}, "/?access_token=s3cret%2Btoken"), access).ok).toBe(true);
    expect(authorizeUpgrade(upgrade({}, "/?access_token=nope"), access).ok).toBe(false);
  });

  it("still checks the origin when the token is right", () => {
    const access = { allowedOrigins: ALLOWED, token: "s3cret-token" };
    const req = upgrade({ origin: "http://other.example", authorization: "Bearer s3cret-token" });
    expect(authorizeUpgrade(req, access)).toMatchObject({ ok: false, status: 403 });
  });

  it("survives a request target that is not a valid URL", () => {
    const access = { allowedOrigins: ALLOWED, token: "s3cret-token" };
    expect(authorizeUpgrade(upgrade({}, "//"), access)).toMatchObject({ ok: false, status: 401 });
  });

  it("adapts to the ws verifyClient callback and logs the refusal", () => {
    const logger = { warn: vi.fn() };
    const verify = createUpgradeVerifier({ allowedOrigins: ALLOWED, logger });
    const cb = vi.fn();
    verify({ req: upgrade({ origin: "http://other.example" }) }, cb);
    expect(cb).toHaveBeenLastCalledWith(false, 403, "Origin not allowed");
    expect(logger.warn).toHaveBeenCalledOnce();
    verify({ req: upgrade() }, cb);
    expect(cb).toHaveBeenLastCalledWith(true);
  });
});

describe("env helpers", () => {
  it("falls back to loopback for an unset or blank HOST", () => {
    expect(bindHost(undefined)).toBe("127.0.0.1");
    expect(bindHost("  ")).toBe("127.0.0.1");
    expect(bindHost(" 0.0.0.0 ")).toBe("0.0.0.0");
  });

  it("only accepts tokens that fit in an Authorization header", () => {
    expect(apiTokenError("abc.DEF-123_~+/=")).toBeNull();
    expect(apiTokenError("two words")).toMatch(/printable/);
    expect(apiTokenError("caf\u00e9")).toMatch(/printable/);
  });
});
