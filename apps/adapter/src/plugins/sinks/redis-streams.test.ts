import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactConfig } from "../../utils/redact";

type Reply = [Error | null, string | null];

const clients: FakeRedis[] = [];
/** What each XADD of the next pipelines answers, by stream. */
let refuse: Record<string, string> = {};
let connectError: Error | null = null;

class FakeRedis extends EventEmitter {
  status = "wait";
  added: unknown[][] = [];
  pipelines = 0;
  ping = vi.fn(async () => "PONG");
  quit = vi.fn(async () => "OK");
  disconnect = vi.fn();
  constructor(readonly options: any) {
    super();
    clients.push(this);
  }
  async connect() {
    if (connectError) {
      this.emit("error", connectError);
      throw new Error("Connection is closed.");
    }
    this.status = "ready";
    this.emit("ready");
  }
  pipeline() {
    this.pipelines++;
    const replies: Reply[] = [];
    return {
      xadd: (...args: unknown[]) => {
        const error = refuse[String(args[0])];
        if (!error) this.added.push(args);
        replies.push(error ? [new Error(error), null] : [null, "1-0"]);
      },
      exec: async () => replies,
    };
  }
}

vi.mock("ioredis", () => ({ default: FakeRedis }));

const { RedisStreamsSink } = await import("./redis-streams");

const at = (id: string, extra: object = {}) => ({ id, latitude: -1.3, longitude: 36.8, ...extra });

async function connectSink(config: object = {}) {
  const sink = new RedisStreamsSink();
  await sink.connect({ host: "cache", ...config });
  return { sink, client: clients.at(-1)! };
}

afterEach(() => {
  clients.length = 0;
  refuse = {};
  connectError = null;
});

describe("RedisStreamsSink", () => {
  it("appends one entry per vehicle and trims the stream approximately", async () => {
    const { sink, client } = await connectSink();
    const result = await sink.publishUpdates([at("v1", { timestamp: 5 }), at("v2")]);
    expect(result).toEqual({ attempted: 2, succeeded: 2, failures: [] });
    const data = JSON.stringify(at("v1", { timestamp: 5 }));
    expect(client.added[0]).toEqual([
      "moveet:vehicles:positions",
      ...["MAXLEN", "~", 100_000, "*", "id", "v1", "data", data],
    ]);
    expect(client.pipelines).toBe(1);
  });

  it("uses a stream per vehicle, keeps ids inside their part, and can keep everything", async () => {
    const { sink, client } = await connectSink({ stream: "fleet:{id}", maxLength: "0" });
    await sink.publishUpdates([at("a:b")]);
    expect(client.added[0].slice(0, 2)).toEqual(["fleet:a%3Ab", "*"]);
  });

  it("splits a large publish into pipelines", async () => {
    const { sink, client } = await connectSink({ pipelineSize: 2 });
    await sink.publishUpdates([at("a"), at("b"), at("c")]);
    expect(client.pipelines).toBe(2);
    expect(client.added.map((args) => args[6])).toEqual(["a", "b", "c"]);
  });

  it("groups by stream in batch mode", async () => {
    const { sink, client } = await connectSink({ batchMode: "true", stream: "f:{fleetId|none}" });
    const north = { metadata: { fleetId: "north" } };
    const updates = [at("a", north), at("b"), at("c", north)];
    expect(await sink.publishUpdates(updates)).toMatchObject({ attempted: 3, succeeded: 3 });
    expect(client.added.map((args) => args[0])).toEqual(["f:north", "f:none"]);
    const { vehicles } = JSON.parse(String(client.added[0].at(-1)));
    expect(vehicles.map((v: { id: string }) => v.id)).toEqual(["a", "c"]);
  });

  it("reports the error of a single command, and throws when all fail", async () => {
    refuse = { "s:b": "WRONGTYPE wrong kind of value" };
    const { sink } = await connectSink({ stream: "s:{id}" });
    expect(await sink.publishUpdates([at("a"), at("b")])).toEqual({
      attempted: 2,
      succeeded: 1,
      failures: [{ itemId: "b", error: "WRONGTYPE wrong kind of value" }],
    });
    await expect(sink.publishUpdates([at("b")])).rejects.toThrow(/0 of 1 .*WRONGTYPE/);
  });

  it("queues nothing while the server is away, and reconnects with a growing delay", async () => {
    const { sink, client } = await connectSink({ reconnectPeriodMs: 100 });
    expect(client.options).toMatchObject({
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
    });
    expect([1, 2, 3, 20].map(client.options.retryStrategy)).toEqual([100, 200, 400, 30_000]);

    client.status = "reconnecting";
    client.emit("error", new Error("connect ECONNREFUSED"));
    await expect(sink.publishUpdates([at("a")])).rejects.toThrow(/not connected.*ECONNREFUSED/);
    expect(await sink.healthCheck()).toEqual({ healthy: false, message: "connect ECONNREFUSED" });

    client.status = "ready";
    client.emit("ready");
    expect(await sink.publishUpdates([at("a")])).toMatchObject({ succeeded: 1 });
    expect(await sink.healthCheck()).toMatchObject({ healthy: true });
  });

  it("names the cause of a failed connect and gives up at once", async () => {
    connectError = new Error("WRONGPASS invalid username-password pair");
    const sink = new RedisStreamsSink();
    await expect(sink.connect({ password: "wrong-secret" })).rejects.toThrow(/WRONGPASS/);
    expect(clients[0].options.retryStrategy(1)).toBeNull();
    expect(clients[0].disconnect).toHaveBeenCalled();
  });

  it("reads host, login, database and TLS from the url", async () => {
    const url = "rediss://sim:p%40ss-word@[::1]:7000/3";
    const { client } = await connectSink({ url, tlsRejectUnauthorized: "false" });
    expect(client.options).toMatchObject({
      host: "::1",
      port: 7000,
      username: "sim",
      password: "p@ss-word",
      db: 3,
      tls: { rejectUnauthorized: false },
    });
  });

  it("reports a failing ping, and closes even when quit fails", async () => {
    const { sink, client } = await connectSink();
    client.ping.mockRejectedValueOnce(new Error("Command timed out"));
    expect(await sink.healthCheck()).toMatchObject({
      healthy: false,
      message: "Command timed out",
    });
    client.quit.mockRejectedValueOnce(new Error("Connection is closed."));
    await sink.disconnect();
    expect(client.disconnect).toHaveBeenCalled();
  });

  it.each([
    [{ url: "http://cache" }, /redis:\/\/ or rediss:\/\//],
    [{ url: "redis://cache/x" }, /database number/],
    [{ url: "redis://cache", tlsCa: "/ca.pem" }, /TLS options need a rediss:/],
    [{ stream: "s:{id" }, /brace/],
    [{ maxLength: -1 }, /maxLength must be a whole number/],
    [{ username: "sim" }, /username needs a password/],
    [{ payloadTemplate: "[]" }, /payloadTemplate/],
  ])("rejects %j", (config, message) => {
    expect(new RedisStreamsSink().validateConfig(config).join()).toMatch(message);
  });

  it("hides secrets", () => {
    const config = { url: "redis://sim:hidden-1@cache", password: "hidden-2", tlsKey: "hidden-3" };
    const { configSchema } = new RedisStreamsSink();
    expect(JSON.stringify(redactConfig(config, configSchema))).not.toContain("hidden");
  });
});
