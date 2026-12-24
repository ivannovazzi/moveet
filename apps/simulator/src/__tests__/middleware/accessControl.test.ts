import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { accessControl } from "../../middleware/accessControl";

function app(token = "") {
  const server = express();
  server.use(accessControl({ corsOrigins: ["http://localhost:5012"], apiToken: token }));
  server.use(express.json());
  server.get("/health", (_req, res) => void res.json({ status: "ok" }));
  server.get("/vehicles", (_req, res) => void res.json([]));
  server.post("/start", (_req, res) => void res.json({ status: "started" }));
  return server;
}

describe("accessControl", () => {
  it("answers the UI origin with CORS headers and other origins without", async () => {
    const ui = await request(app()).get("/vehicles").set("Origin", "http://localhost:5012");
    expect(ui.headers["access-control-allow-origin"]).toBe("http://localhost:5012");
    const other = await request(app()).get("/vehicles").set("Origin", "http://other.example");
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("stops a cross-site write that needs no preflight", async () => {
    const res = await request(app())
      .post("/start")
      .set("Origin", "http://other.example")
      .type("text/plain")
      .send("{}");
    expect(res.status).toBe(403);
  });

  it("serves scripts and services that send no Origin", async () => {
    expect((await request(app()).post("/start").send({})).status).toBe(200);
  });

  it("answers the preflight for a token request before asking for the token", async () => {
    const res = await request(app("s3cret-token"))
      .options("/start")
      .set("Origin", "http://localhost:5012")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "authorization,content-type");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-headers"]).toContain("authorization");
  });

  it("lets the browser read a 401 so the UI can show it", async () => {
    const res = await request(app("s3cret-token"))
      .get("/vehicles")
      .set("Origin", "http://localhost:5012");
    expect(res.status).toBe(401);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5012");
  });

  it("accepts the token, and keeps /health open", async () => {
    const server = app("s3cret-token");
    const ok = await request(server).get("/vehicles").set("Authorization", "Bearer s3cret-token");
    expect(ok.status).toBe(200);
    expect((await request(server).get("/health")).status).toBe(200);
  });
});
