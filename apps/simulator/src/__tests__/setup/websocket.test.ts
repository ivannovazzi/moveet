import { describe, it, expect, afterEach, vi } from "vitest";
import http from "http";
import type { AddressInfo } from "net";
import WebSocket from "ws";
import { BINARY_VEHICLES_PROTOCOL, VehicleFrameReader } from "@moveet/shared-types";
import { setupWebSocket } from "../../setup/websocket";
import { WeatherManager, type FetchLike } from "../../modules/weather/WeatherManager";

vi.mock("../../utils/logger", () => {
  const log = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { default: log, createLogger: () => log };
});

describe("setupWebSocket", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  it("sends the current weather to a client as soon as it connects", async () => {
    const weather = new WeatherManager(
      { enabled: false, pollIntervalMs: 60_000, lat: 0, lon: 0, fetchTimeoutMs: 1000 },
      vi.fn<FetchLike>()
    );
    weather.setOverride({ condition: "rain" });

    const server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { wss, broadcaster } = setupWebSocket(server, {
      onClientConnected: (ws, b) => b.sendTo(ws, "weather", weather.state()),
    });
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
      () => new Promise<void>((resolve) => wss.close(() => resolve())),
      () => broadcaster.stop()
    );

    const port = (server.address() as AddressInfo).port;
    const client = new WebSocket(`ws://127.0.0.1:${port}`);
    cleanups.push(() => client.terminate());
    const first = await new Promise<{ type: string; data: unknown }>((resolve, reject) => {
      client.once("message", (raw) => resolve(JSON.parse(raw.toString())));
      client.once("error", reject);
    });

    expect(first.type).toBe("weather");
    expect(first.data).toEqual(weather.state());
  });

  describe("vehicle encoding negotiation", () => {
    const update = {
      id: "v1",
      name: "Unit 1",
      type: "car" as const,
      position: [-1.25, 36.75] as [number, number],
      speed: 30,
      heading: 90,
    };

    async function firstFrame(protocols: string[]) {
      const server = http.createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { wss, broadcaster } = setupWebSocket(server);
      cleanups.push(
        () => new Promise<void>((resolve) => server.close(() => resolve())),
        () => new Promise<void>((resolve) => wss.close(() => resolve())),
        () => broadcaster.stop()
      );
      const port = (server.address() as AddressInfo).port;
      const client = new WebSocket(`ws://127.0.0.1:${port}`, protocols);
      cleanups.push(() => client.terminate());
      await new Promise<void>((resolve, reject) => {
        client.once("open", resolve);
        client.once("error", reject);
      });
      const received = new Promise<{ data: Buffer; isBinary: boolean }>((resolve) =>
        client.once("message", (data: Buffer, isBinary) => resolve({ data, isBinary }))
      );
      broadcaster.queueVehicleUpdate(update);
      return { protocol: client.protocol, ...(await received) };
    }

    it("sends JSON text to a client that asks for nothing", async () => {
      const { protocol, data, isBinary } = await firstFrame([]);
      expect(protocol).toBe("");
      expect(isBinary).toBe(false);
      expect(JSON.parse(data.toString())).toEqual({ type: "vehicles", data: [update] });
    });

    it("sends binary frames to a client that offers the protocol", async () => {
      const { protocol, data, isBinary } = await firstFrame([BINARY_VEHICLES_PROTOCOL]);
      expect(protocol).toBe(BINARY_VEHICLES_PROTOCOL);
      expect(isBinary).toBe(true);
      expect(new VehicleFrameReader().read(data)).toEqual([update]);
    });
  });

  /** Resolves "open", or the HTTP status the upgrade was refused with. */
  async function connect(
    access: { allowedOrigins: string[] | "*"; token?: string } | undefined,
    options: WebSocket.ClientOptions = {},
    query = ""
  ): Promise<"open" | number> {
    const server = http.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { wss, broadcaster } = setupWebSocket(server, access ? { access } : {});
    cleanups.push(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
      () => new Promise<void>((resolve) => wss.close(() => resolve())),
      () => broadcaster.stop()
    );
    const { port } = server.address() as AddressInfo;
    const client = new WebSocket(`ws://127.0.0.1:${port}/${query}`, options);
    cleanups.push(() => client.terminate());
    return new Promise((resolve, reject) => {
      client.once("open", () => resolve("open"));
      client.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      client.once("error", reject);
    });
  }

  it("refuses an upgrade from an unlisted browser origin by default", async () => {
    expect(await connect(undefined, { origin: "http://other.example" })).toBe(403);
  });

  it("applies the same rules to a client that offers the binary protocol", async () => {
    const access = { allowedOrigins: ["http://localhost:5012"], token: "s3cret-token" };
    const offer = { protocol: BINARY_VEHICLES_PROTOCOL } as WebSocket.ClientOptions;
    const headers = { authorization: "Bearer s3cret-token" };
    expect(await connect(access, { ...offer, headers })).toBe("open");
    expect(await connect(access, offer)).toBe(401);
    expect(await connect(access, { ...offer, headers, origin: "http://other.example" })).toBe(403);
  });

  it("accepts the local UI origin and clients that send no Origin by default", async () => {
    expect(await connect(undefined, { origin: "http://localhost:5012" })).toBe("open");
    expect(await connect(undefined)).toBe("open");
  });

  it("requires the API token once one is set", async () => {
    const access = { allowedOrigins: ["http://localhost:5012"], token: "s3cret-token" };
    expect(await connect(access)).toBe(401);
    expect(await connect(access, { headers: { authorization: "Bearer s3cret-token" } })).toBe(
      "open"
    );
    expect(await connect(access, {}, "?access_token=s3cret-token")).toBe("open");
    expect(await connect(access, {}, "?access_token=wrong")).toBe(401);
  });
});
