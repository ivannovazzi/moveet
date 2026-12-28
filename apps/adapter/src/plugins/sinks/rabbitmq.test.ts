import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactConfig } from "../../utils/redact";

type Confirm = (err: Error | null) => void;
interface Published {
  exchange: string;
  key: string;
  body: any;
  options: any;
}

/** How the fake broker answers a message; the default confirms it. */
type Answer = (message: Published, confirm: Confirm, channel: FakeChannel) => void;
const broker = {
  answer: ((_message, confirm) => confirm(null)) as Answer,
  down: null as Error | null,
  hang: false,
  models: [] as FakeModel[],
  published: [] as Published[],
};

class FakeChannel extends EventEmitter {
  writable = true;
  assertExchange = vi.fn(async () => ({}));
  checkExchange = vi.fn(async () => ({}));
  waitForConfirms = vi.fn(async () => {});
  close = vi.fn(async () => {});
  publish(exchange: string, key: string, content: Buffer, options: any, confirm: Confirm) {
    const message = { exchange, key, body: JSON.parse(content.toString()), options };
    broker.published.push(message);
    setImmediate(() => broker.answer(message, confirm, this));
    return this.writable;
  }
}

class FakeModel extends EventEmitter {
  channel = new FakeChannel();
  connection = { stream: { destroyed: false, destroy: vi.fn() } };
  constructor(
    readonly server: any,
    readonly socket: any
  ) {
    super();
    broker.models.push(this);
  }
  createConfirmChannel = async () => this.channel;
  createChannel = vi.fn(async () => ({ close: async () => {} }));
  close = vi.fn(async () => {});
}

vi.mock("amqplib", () => ({
  connect: async (server: unknown, socket: unknown) => {
    if (broker.hang) await new Promise(() => {});
    if (broker.down) throw broker.down;
    return new FakeModel(server, socket);
  },
}));

const { RabbitMqSink } = await import("./rabbitmq");

const at = (id: string, extra: object = {}) => ({ id, latitude: -1.3, longitude: 36.8, ...extra });
const sinks: Array<InstanceType<typeof RabbitMqSink>> = [];

async function connectSink(config: object = {}) {
  const sink = new RabbitMqSink();
  await sink.connect({ url: "amqp://broker", ...config });
  sinks.push(sink);
  return { sink, model: broker.models.at(-1)! };
}

afterEach(async () => {
  for (const sink of sinks.splice(0)) await sink.disconnect();
  Object.assign(broker, { down: null, hang: false, models: [], published: [] });
  broker.answer = (_message, confirm) => confirm(null);
});

describe("RabbitMqSink", () => {
  it("declares a durable topic exchange and publishes persistent, confirmed messages", async () => {
    const { sink, model } = await connectSink();
    const result = await sink.publishUpdates([at("v1", { timestamp: 5 }), at("a.b")], {
      correlationId: "req-1",
    });
    expect(result).toEqual({ attempted: 2, succeeded: 2, failures: [] });
    expect(model.channel.assertExchange).toHaveBeenCalledWith("moveet.vehicles", "topic", {
      durable: true,
    });
    expect(broker.published.map((m) => m.key)).toEqual([
      "vehicles.v1.position",
      "vehicles.a%2Eb.position",
    ]);
    expect(broker.published[0]).toMatchObject({
      exchange: "moveet.vehicles",
      body: at("v1", { timestamp: 5 }),
      options: {
        persistent: true,
        mandatory: false,
        contentType: "application/json",
        headers: { "x-request-id": "req-1" },
      },
    });
  });

  it("can use an existing exchange, transient messages and batches", async () => {
    const { sink, model } = await connectSink({
      exchange: "fleet",
      declareExchange: "false",
      persistent: false,
      batchMode: true,
      batchSize: 2,
    });
    await sink.publishUpdates([at("a"), at("b"), at("c")]);
    expect(model.channel.checkExchange).toHaveBeenCalledWith("fleet");
    expect(model.channel.assertExchange).not.toHaveBeenCalled();
    expect(broker.published.map((m) => [m.key, m.body.vehicles.length])).toEqual([
      ["vehicles.positions", 2],
      ["vehicles.positions", 1],
    ]);
    expect(broker.published[0].options.persistent).toBe(false);
  });

  it("reports a refused and an unroutable message, and delivers the others", async () => {
    broker.answer = ({ key, options }, confirm, channel) => {
      if (key === "nack") return confirm(new Error("message nacked"));
      if (key === "lost") {
        const properties = { messageId: options.messageId };
        channel.emit("return", { fields: { replyText: "NO_ROUTE" }, properties });
      }
      confirm(null);
    };
    const { sink } = await connectSink({ routingKey: "{id}", mandatory: true });
    expect(await sink.publishUpdates([at("ok"), at("nack"), at("lost")])).toEqual({
      attempted: 3,
      succeeded: 1,
      failures: [
        { itemId: "nack", error: "message nacked" },
        { itemId: "lost", error: 'no queue is bound for routing key "lost" (NO_ROUTE)' },
      ],
    });
  });

  it("sends at most maxInflight unconfirmed messages", async () => {
    let open = 0;
    let most = 0;
    broker.answer = (_message, confirm) => {
      most = Math.max(most, ++open);
      setTimeout(() => {
        open--;
        confirm(null);
      }, 1);
    };
    const { sink } = await connectSink({ maxInflight: 3 });
    const updates = Array.from({ length: 20 }, (_, i) => at(`v${i}`));
    expect(await sink.publishUpdates(updates)).toMatchObject({ succeeded: 20 });
    expect(most).toBeLessThanOrEqual(3);
  });

  it("waits for a socket that is behind before it sends more", async () => {
    const { sink, model } = await connectSink({ maxInflight: 1 });
    model.channel.writable = false;
    const publishing = sink.publishUpdates([at("a"), at("b")]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(broker.published).toHaveLength(1);
    model.channel.writable = true;
    model.channel.emit("drain");
    expect(await publishing).toMatchObject({ succeeded: 2 });
  });

  it("replaces a connection that does not confirm in time", async () => {
    broker.answer = () => {};
    const { sink, model } = await connectSink({ publishTimeoutMs: 30, reconnectPeriodMs: 10 });
    await expect(sink.publishUpdates([at("a")])).rejects.toThrow("not confirmed within 30ms");
    expect(model.connection.stream.destroy).toHaveBeenCalled();
    await vi.waitFor(() => expect(broker.models).toHaveLength(2));
  });

  it("fails while the broker is away and reconnects by itself", async () => {
    const { sink, model } = await connectSink({ reconnectPeriodMs: 10 });
    broker.down = new Error("connect ECONNREFUSED");
    // amqplib closes the channels first and then names the reason.
    model.channel.emit("close");
    model.emit("close", new Error("CONNECTION_FORCED"));
    await vi.waitFor(async () => expect((await sink.healthCheck()).healthy).toBe(false));
    await expect(sink.publishUpdates([at("a")])).rejects.toThrow(/not connected \(.+\)/);
    await vi.waitFor(async () =>
      expect((await sink.healthCheck()).message).toBe("connect ECONNREFUSED")
    );
    broker.down = null;
    await vi.waitFor(async () => expect((await sink.healthCheck()).healthy).toBe(true));
    expect(await sink.publishUpdates([at("a")])).toMatchObject({ succeeded: 1 });
    expect(broker.published).toHaveLength(1);
  });

  it("reports the reason when the broker closes the channel", async () => {
    const { sink } = await connectSink({ reconnectPeriodMs: 0 });
    broker.answer = (_message, confirm, channel) => {
      channel.emit("error", new Error("NOT_FOUND - no exchange"));
      confirm(new Error("channel closed"));
      channel.emit("close");
    };
    await expect(sink.publishUpdates([at("a")])).rejects.toThrow("NOT_FOUND - no exchange");
  });

  it("refuses to publish while the broker blocks publishers", async () => {
    const { sink, model } = await connectSink();
    model.emit("blocked", "low on memory");
    await expect(sink.publishUpdates([at("a")])).rejects.toThrow(
      /blocks publishers: low on memory/
    );
    expect(await sink.healthCheck()).toMatchObject({ healthy: false });
    model.emit("unblocked");
    expect(await sink.publishUpdates([at("a")])).toMatchObject({ succeeded: 1 });
  });

  it("bounds a connect that gets no answer and names the server, not the login", async () => {
    broker.hang = true;
    const error = await new RabbitMqSink()
      .connect({ url: "amqp://sim:hidden-pass@broker:5673", connectTimeoutMs: 20 })
      .catch((err: Error) => err);
    expect(String(error)).toContain("cannot connect to broker:5673: no answer within 20ms");
    expect(String(error)).not.toContain("hidden-pass");
  });

  it("explains a refused virtual host", async () => {
    broker.down = new Error("Expected ConnectionOpenOk; got <ConnectionClose channel:0>");
    await expect(new RabbitMqSink().connect({ url: "amqp://b" })).rejects.toThrow(/virtual host/);
  });

  it("passes login, virtual host and TLS on, and closes cleanly", async () => {
    const { sink, model } = await connectSink({
      url: "amqps://sim:p%40ss@broker/ignored",
      vhost: "a/b",
      tlsCa: "-----BEGIN CERTIFICATE-----",
    });
    expect(model.server).toMatchObject({
      protocol: "amqps",
      port: 5671,
      username: "sim",
      password: "p@ss",
      vhost: "a%2Fb",
    });
    expect(model.socket).toMatchObject({ rejectUnauthorized: true, ca: expect.any(String) });
    await sink.disconnect();
    expect(model.channel.waitForConfirms).toHaveBeenCalled();
    expect(model.close).toHaveBeenCalled();
  });

  it.each([
    [{}, /url is required/],
    [{ url: "broker" }, /not a valid URL/],
    [{ url: "http://broker" }, /amqp:\/\/ or amqps:/],
    [{ url: "amqp://b", tlsCa: "/ca.pem" }, /TLS options need/],
    [{ url: "amqps://b", tlsCert: "/c.pem" }, /tlsCert and tlsKey/],
    [{ url: "amqp://b", username: "sim" }, /set together/],
    [{ url: "amqp://b", routingKey: "v.#" }, /wildcards/],
    [{ url: "amqp://b", exchangeType: "x" }, /exchangeType/],
    [{ url: "amqp://b", exchange: "x".repeat(256) }, /longer than 255/],
    [{ url: "amqp://%zz@b" }, /percent-encoded/],
  ])("rejects %j", (config, message) => {
    expect(new RabbitMqSink().validateConfig(config).join()).toMatch(message);
  });

  it("hides secrets", () => {
    const config = { url: "amqp://sim:hidden-1@b", password: "hidden-2", tlsKey: "hidden-3" };
    const { configSchema } = new RabbitMqSink();
    expect(JSON.stringify(redactConfig(config, configSchema))).not.toContain("hidden");
  });
});
