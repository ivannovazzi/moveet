import { afterEach, describe, expect, it, vi } from "vitest";
import { redactConfig, restoreRedactedConfig } from "../../utils/redact";

interface Published {
  subject: string;
  body: any;
  headers?: { get(name: string): string };
}

const server = {
  down: null as Error | null,
  connections: [] as FakeConnection[],
  published: [] as Published[],
  /** Subjects the server refuses, reported on the side. */
  denied: new Set<string>(),
  stuck: false,
  store: (async () => ({ stream: "FLEET" })) as (subject: string) => Promise<unknown>,
};

const actual =
  await vi.importActual<typeof import("@nats-io/transport-node")>("@nats-io/transport-node");

class FakeConnection {
  private end: (err?: Error) => void = () => {};
  private events: unknown[] = [];
  private wake: () => void = () => {};
  private done = false;
  private readonly ended = new Promise<Error | undefined>((resolve) => {
    this.end = resolve;
  });
  drain = vi.fn(async () => this.lose());
  close = vi.fn(async () => this.lose());
  constructor(readonly options: any) {
    server.connections.push(this);
  }
  lose(err?: Error) {
    this.done = true;
    this.end(err);
    this.wake();
  }
  closed = () => this.ended;
  isClosed = () => this.done;
  rtt = async () => {
    if (server.stuck) await new Promise(() => {});
    return 1;
  };
  publish(subject: string, payload: string, options: any) {
    if (payload.length > 1_000) throw new Error("max_payload exceeded");
    if (server.denied.has(subject)) {
      const text = `Permissions Violation for Publish to "${subject}"`;
      const error = new actual.PermissionViolationError(text, "publish", subject);
      this.events.push({ type: "error", error });
      this.wake();
      return;
    }
    server.published.push({ subject, body: JSON.parse(payload), headers: options?.headers });
  }
  flush = this.rtt;
  async *status() {
    while (!this.done) {
      yield* this.events.splice(0);
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}

vi.mock("@nats-io/transport-node", async () => ({
  ...actual,
  connect: async (options: unknown) => {
    if (server.down) throw server.down;
    return new FakeConnection(options);
  },
}));
vi.mock("@nats-io/jetstream", () => ({
  jetstream: () => ({ publish: (subject: string) => server.store(subject) }),
}));

const { NatsSink } = await import("./nats");

const at = (id: string, extra: object = {}) => ({ id, latitude: -1.3, longitude: 36.8, ...extra });
const sinks: Array<InstanceType<typeof NatsSink>> = [];

async function connectSink(config: object = {}) {
  const sink = new NatsSink();
  await sink.connect({ servers: "nats://one,two:4333", ...config });
  sinks.push(sink);
  return { sink, connection: server.connections.at(-1)! };
}

afterEach(async () => {
  for (const sink of sinks.splice(0)) await sink.disconnect();
  Object.assign(server, { down: null, connections: [], published: [], stuck: false });
  server.denied.clear();
  server.store = async () => ({ stream: "FLEET" });
});

describe("NatsSink", () => {
  it("publishes one message per vehicle with the request id", async () => {
    const { sink, connection } = await connectSink();
    const result = await sink.publishUpdates([at("v1", { timestamp: 5 }), at("a.b *>")], {
      correlationId: "req-1",
    });
    expect(result).toEqual({ attempted: 2, succeeded: 2, failures: [] });
    expect(server.published.map((m) => m.subject)).toEqual([
      "moveet.vehicles.v1.position",
      "moveet.vehicles.a%2Eb%20%2A%3E.position",
    ]);
    expect(server.published[0].body).toEqual(at("v1", { timestamp: 5 }));
    expect(server.published[0].headers?.get("x-request-id")).toBe("req-1");
    expect(connection.options).toMatchObject({
      servers: ["one:4222", "two:4333"],
      reconnect: false,
    });
  });

  it("reports refused and oversized messages and delivers the others", async () => {
    server.denied.add("secret");
    const { sink } = await connectSink({ subject: "{id}" });
    const updates = [at("ok"), at("secret"), at("big", { metadata: { x: "x".repeat(2_000) } })];
    expect(await sink.publishUpdates(updates)).toEqual({
      attempted: 3,
      succeeded: 1,
      failures: [
        { itemId: "secret", error: expect.stringContaining("Permissions Violation") },
        { itemId: "big", error: "max_payload exceeded" },
      ],
    });
  });

  it("drops a connection that does not answer, so nothing is sent later", async () => {
    const { sink, connection } = await connectSink({ publishTimeoutMs: 20, reconnectPeriodMs: 0 });
    server.stuck = true;
    await expect(sink.publishUpdates([at("a")])).rejects.toThrow("not confirmed within 20ms");
    expect(connection.close).toHaveBeenCalled();
  });

  it("counts a JetStream message once it is stored, and explains the failures", async () => {
    server.store = async (subject) => {
      if (subject === "timeout") throw new actual.TimeoutError();
      if (subject === "nowhere") throw new Error("no responders");
      if (subject === "full") throw new Error("maximum messages exceeded");
      return { stream: "FLEET" };
    };
    const { sink } = await connectSink({ jetStream: "true", subject: "{id}", maxInflight: 2 });
    const updates = ["ok", "timeout", "nowhere", "full"].map((id) => at(id));
    expect(await sink.publishUpdates(updates)).toEqual({
      attempted: 4,
      succeeded: 1,
      failures: [
        { itemId: "timeout", error: "not confirmed within 5000ms" },
        { itemId: "nowhere", error: 'no JetStream stream stores the subject "nowhere"' },
        { itemId: "full", error: "maximum messages exceeded" },
      ],
    });
  });

  it("fails JetStream messages that are waiting when the connection ends", async () => {
    server.store = () => new Promise(() => {});
    const { sink, connection } = await connectSink({ jetStream: true, reconnectPeriodMs: 0 });
    const publishing = sink.publishUpdates([at("a")]);
    connection.lose(new Error("server shutdown"));
    await expect(publishing).rejects.toThrow("server shutdown");
  });

  it("fails while the server is away and reconnects by itself", async () => {
    const { sink, connection } = await connectSink({ reconnectPeriodMs: 10 });
    server.down = new Error("connection refused");
    connection.lose();
    await vi.waitFor(async () =>
      expect(await sink.healthCheck()).toEqual({ healthy: false, message: "connection refused" })
    );
    await expect(sink.publishUpdates([at("a")])).rejects.toThrow(/not connected/);
    server.down = null;
    await vi.waitFor(async () => expect((await sink.healthCheck()).healthy).toBe(true));
    await sink.publishUpdates([at("b")]);
    expect(server.published.map((m) => m.body.id)).toEqual(["b"]);
  });

  it("uses a shared subject in batch mode and closes cleanly", async () => {
    const { sink, connection } = await connectSink({ batchMode: true });
    await sink.publishUpdates([at("a"), at("b")]);
    expect(server.published.map((m) => m.subject)).toEqual(["moveet.vehicles.positions"]);
    await sink.disconnect();
    expect(connection.drain).toHaveBeenCalled();
  });

  it("passes each kind of login and TLS on", async () => {
    const login = { username: "sim", password: "secret-pass" };
    expect((await connectSink(login)).connection.options).toMatchObject({
      user: "sim",
      pass: "secret-pass",
    });
    const secure = await connectSink({ servers: "tls://one", token: "secret-token" });
    expect(secure.connection.options).toMatchObject({
      token: "secret-token",
      tls: { rejectUnauthorized: true },
    });
    const credentials = "-----BEGIN NATS USER JWT-----";
    expect((await connectSink({ credentials })).connection.options.authenticator).toBeTypeOf(
      "function"
    );
  });

  it("names the servers, not the login, when it cannot connect", async () => {
    server.down = new Error("Authorization Violation");
    const error = await new NatsSink()
      .connect({ servers: "one", token: "secret-token" })
      .catch((err: Error) => err);
    expect(String(error)).toContain("cannot connect to one:4222: Authorization Violation");
    expect(String(error)).not.toContain("secret-token");
  });

  it.each([
    [{}, /servers is required/],
    [{ servers: "http://one" }, /nats:\/\/ or tls:/],
    [{ servers: "nats://sim:hidden@one" }, /put credentials in their own fields/],
    [{ servers: "one", username: "sim" }, /set together/],
    [{ servers: "one", token: "a", credentials: "b" }, /only one of/],
    [{ servers: "one", subject: "a..b" }, /empty part/],
    [{ servers: "one", subject: "a.>" }, /wildcards/],
    [{ servers: "one", subject: "$JS.{id}" }, /reserved/],
    [{ servers: "one", subject: "a b" }, /spaces/],
  ])("rejects %j", (config, message) => {
    const problems = new NatsSink().validateConfig(config).join();
    expect(problems).toMatch(message);
    expect(problems).not.toContain("hidden");
  });

  it("hides secrets and does not reuse them for other servers", () => {
    const { configSchema } = new NatsSink();
    const stored = {
      servers: "nats://one:4222,nats://two:4222",
      password: "hidden-1",
      token: "hidden-2",
      credentials: "hidden-3",
    };
    const shown = redactConfig(stored, configSchema);
    expect(JSON.stringify(shown)).not.toContain("hidden");
    expect(restoreRedactedConfig(shown, stored, configSchema)).toEqual(stored);
    const moved = { ...shown, servers: "nats://one:4222,nats://evil:4222" };
    expect(() => restoreRedactedConfig(moved, stored, configSchema)).toThrow(/"servers" changed/);
  });
});
