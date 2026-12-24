import { describe, it, expect, vi, afterEach } from "vitest";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";

vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("../utils/logger", () => {
  const log = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { default: log, createLogger: () => log };
});
vi.mock("ioredis", () => ({
  default: class {
    on() {}
    async subscribe() {}
    async quit() {}
  },
}));

const PORT = 20_000 + Math.floor(Math.random() * 20_000);

describe("WS gateway access control", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    vi.unstubAllEnvs();
  });

  it("binds loopback, checks the origin and requires the token", async () => {
    vi.stubEnv("REDIS_URL", "redis://unused");
    vi.stubEnv("WS_GATEWAY_PORT", String(PORT));
    vi.stubEnv("API_TOKEN", "s3cret-token");
    const { startGateway } = await import("../ws-gateway");
    const gateway = await startGateway();
    close = gateway.close;
    const { address, port } = gateway.server.address() as AddressInfo;
    expect(address).toBe("127.0.0.1");

    const connect = (options: WebSocket.ClientOptions) =>
      new Promise<"open" | number>((resolve, reject) => {
        const client = new WebSocket(`ws://127.0.0.1:${port}`, options);
        client.once("open", () => {
          resolve("open");
          client.close();
        });
        client.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
        client.once("error", reject);
      });

    const headers = { authorization: "Bearer s3cret-token" };
    expect(await connect({ headers })).toBe("open");
    expect(await connect({ headers, origin: "http://other.example" })).toBe(403);
    expect(await connect({})).toBe(401);
  });
});
