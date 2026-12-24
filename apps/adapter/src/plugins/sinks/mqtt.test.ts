import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import { Aedes, type AedesOptions, type AedesPublishPacket, type Client } from "aedes";
import { createWebSocketStream, WebSocketServer } from "ws";
import { PluginManager } from "../manager";
import type { PluginConfig } from "../types";
import { validatePluginSet } from "../validation";
import { redactConfig, restoreRedactedConfig } from "../../utils/redact";
import { MqttSink } from "./mqtt";

/** Everything started by a test, stopped in reverse order afterwards. */
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Transport = "tcp" | "tls" | "ws" | "wss";

interface BrokerOptions extends AedesOptions {
  port?: number;
  transport?: Transport;
  tls?: { key: Buffer; cert: Buffer; ca: Buffer; requestCert?: boolean };
}

/** A real in-process broker that records what clients publish. */
async function startBroker({ port = 0, transport = "tcp", tls, ...options }: BrokerOptions = {}) {
  const aedes = await Aedes.createBroker(options);
  const messages: AedesPublishPacket[] = [];
  aedes.on("publish", (packet) => {
    if (!packet.topic.startsWith("$SYS")) messages.push(packet);
  });

  const sockets = new Set<Socket>();
  const secure = { ...tls, rejectUnauthorized: tls?.requestCert === true };
  let server: Server;
  if (transport === "tcp") server = createServer((socket) => void aedes.handle(socket));
  else if (transport === "tls")
    server = createTlsServer(secure, (socket: TLSSocket) => void aedes.handle(socket));
  else {
    server = transport === "ws" ? createHttpServer() : createHttpsServer(secure);
    const wss = new WebSocketServer({ server: server as never });
    wss.on("connection", (ws, req) => void aedes.handle(createWebSocketStream(ws), req));
  }
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

  let stopped = false;
  /** Kill the broker the hard way: sockets are cut, no DISCONNECT is sent. */
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    await new Promise<void>((resolve) => aedes.close(resolve));
  };
  cleanups.push(stop);
  return {
    aedes,
    messages,
    sockets,
    stop,
    port: (server.address() as AddressInfo).port,
    on: (topic: string) => messages.filter((m) => m.topic === topic),
    topics: () => messages.map((m) => m.topic),
  };
}

const json = (packet: AedesPublishPacket) => JSON.parse(packet.payload.toString());
const at = (id: string, extra: object = {}) => ({ id, latitude: -1.3, longitude: 36.8, ...extra });
const mqttUrl = (broker: { port: number }) => `mqtt://127.0.0.1:${broker.port}`;

async function connectSink(config: PluginConfig) {
  const sink = new MqttSink();
  await sink.connect(config);
  cleanups.push(() => sink.disconnect());
  return sink;
}

async function healthy(sink: MqttSink) {
  await vi.waitFor(async () => expect((await sink.healthCheck()).healthy).toBe(true), 5_000);
}

describe("MqttSink publishing", () => {
  it("sends one JSON message per vehicle by default, confirmed at QoS 1", async () => {
    const broker = await startBroker();
    const sink = await connectSink({ url: mqttUrl(broker) });

    const result = await sink.publishUpdates([at("v1", { speed: 36 }), at("v2", { timestamp: 5 })]);

    expect(result).toEqual({ attempted: 2, succeeded: 2, failures: [] });
    expect(broker.topics()).toEqual(["moveet/vehicles/v1/position", "moveet/vehicles/v2/position"]);
    expect(json(broker.messages[0])).toEqual({
      ...at("v1", { speed: 36 }),
      timestamp: expect.any(Number),
    });
    expect(json(broker.messages[1]).timestamp).toBe(5);
    expect(broker.messages[0]).toMatchObject({ qos: 1, retain: false });
  });

  it.each([
    ["3.1.1", "0"],
    ["3.1.1", 2],
    ["5", "0"],
    ["5", "1"],
    ["5", "2"],
  ])("publishes over MQTT %s with QoS %s and retain", async (protocolVersion, qos) => {
    const broker = await startBroker();
    const sink = await connectSink({ url: mqttUrl(broker), protocolVersion, qos, retain: "true" });

    await sink.publishUpdates([at("v1")], { correlationId: "req-1" });

    await vi.waitFor(() => expect(broker.messages).toHaveLength(1));
    expect(broker.messages[0]).toMatchObject({ qos: Number(qos), retain: true });
    if (protocolVersion === "5") {
      expect(broker.messages[0].properties).toMatchObject({
        contentType: "application/json",
        userProperties: { "x-request-id": "req-1" },
      });
    }
  });

  it("keeps hostile ids inside one topic level", async () => {
    const broker = await startBroker();
    const sink = await connectSink({ url: mqttUrl(broker), topic: "v/{id}/p" });
    await sink.publishUpdates([at("a/b"), at("#"), at("+"), at("$SYS")]);
    expect(broker.topics()).toEqual(["v/a%2Fb/p", "v/%23/p", "v/%2B/p", "v/%24SYS/p"]);
  });

  it("applies payloadTemplate and fanOut like the redpanda sink", async () => {
    const broker = await startBroker();
    const sink = await connectSink({
      url: mqttUrl(broker),
      topic: "d/{device.id}",
      fanOut: "metadata.devices",
      defaultAltitude: "1650",
      payloadTemplate: '{"deviceId":"device.id","lat":"lat","speed":"speed","alt":"altitude"}',
    });
    const metadata = { devices: [{ id: "d1" }, { id: "d2" }] };

    const result = await sink.publishUpdates([at("v1", { speed: 36, metadata }), at("v2")]);

    expect(result).toMatchObject({ attempted: 2, succeeded: 2 });
    expect(broker.topics()).toEqual(["d/d1", "d/d2"]);
    expect(json(broker.messages[1])).toEqual({ deviceId: "d2", lat: -1.3, speed: 10, alt: 1650 });
  });

  it("groups a batch by topic and splits it at batchSize", async () => {
    const broker = await startBroker();
    const sink = await connectSink({
      url: mqttUrl(broker),
      topic: "fleet/{fleetId|none}/positions",
      batchMode: "true",
      batchSize: "2",
    });
    const north = { metadata: { fleetId: "north" } };

    const result = await sink.publishUpdates([
      at("a", north),
      at("b"),
      at("c", north),
      at("d", north),
    ]);

    expect(result).toEqual({ attempted: 4, succeeded: 4, failures: [] });
    expect(broker.messages.map((m) => [m.topic, json(m).vehicles.map((v: any) => v.id)])).toEqual([
      ["fleet/north/positions", ["a", "c"]],
      ["fleet/north/positions", ["d"]],
      ["fleet/none/positions", ["b"]],
    ]);
    expect(json(broker.messages[0]).timestamp).toMatch(/^\d{4}-.*Z$/);
  });

  it("uses a shared default topic in batch mode and ignores an empty publish", async () => {
    const broker = await startBroker();
    const sink = await connectSink({ url: mqttUrl(broker), batchMode: true, batchSize: 0 });
    expect(await sink.publishUpdates([])).toBeUndefined();
    await sink.publishUpdates([at("a"), at("b")]);
    expect(broker.topics()).toEqual(["moveet/vehicles/positions"]);
  });

  it("delivers a batch far larger than the in-flight window, in order", async () => {
    const broker = await startBroker();
    for (const qos of [0, 1]) {
      broker.messages.length = 0;
      const sink = await connectSink({
        url: mqttUrl(broker),
        qos,
        maxInflight: 7,
        topic: "{id}",
        publishTimeoutMs: 25_000,
      });
      const updates = Array.from({ length: 5_000 }, (_, i) => at(`v${i}`));
      expect(await sink.publishUpdates(updates)).toMatchObject({ succeeded: 5_000, failures: [] });
      await vi.waitFor(() => expect(broker.messages).toHaveLength(5_000), 10_000);
      expect(broker.topics()).toEqual(updates.map((u) => u.id));
      await sink.disconnect();
    }
  }, 60_000);

  it("stays within the Receive Maximum an MQTT 5 broker announces", async () => {
    let open = 0;
    let most = 0;
    const broker = await startBroker({
      receiveMaximum: 3,
      authorizePublish: (_client, _packet, done) => {
        most = Math.max(most, ++open);
        setTimeout(() => {
          open--;
          done(null);
        }, 2);
      },
    });
    const sink = await connectSink({ url: mqttUrl(broker), protocolVersion: "5", qos: 2 });
    const updates = Array.from({ length: 30 }, (_, i) => at(`v${i}`));
    expect(await sink.publishUpdates(updates)).toMatchObject({ succeeded: 30, failures: [] });
    expect(most).toBeLessThanOrEqual(3);
  });
});

describe("MqttSink failures", () => {
  it("reports a message without a topic value and still sends the others", async () => {
    const broker = await startBroker();
    const sink = await connectSink({ url: mqttUrl(broker), topic: "f/{fleetId}/{id}" });
    const result = await sink.publishUpdates([at("v1", { metadata: { fleetId: 7 } }), at("v2")]);
    expect(result).toEqual({
      attempted: 2,
      succeeded: 1,
      failures: [{ itemId: "v2", error: expect.stringContaining("{fleetId} has no value") }],
    });
    expect(broker.topics()).toEqual(["f/7/v1"]);
    await expect(sink.publishUpdates([at("v3")])).rejects.toThrow("0 of 1 MQTT updates delivered");
  });

  it("reports each message an MQTT 5 broker refuses and keeps the connection", async () => {
    const broker = await startBroker({
      authorizePublish: (_client, packet, done) =>
        done(packet.topic.endsWith("/denied") ? new Error("denied") : null),
    });
    const sink = await connectSink({ url: mqttUrl(broker), protocolVersion: "5", topic: "v/{id}" });

    const result = await sink.publishUpdates([at("a"), at("denied"), at("b")]);

    expect(result).toEqual({
      attempted: 3,
      succeeded: 2,
      failures: [{ itemId: "denied", error: expect.stringMatching(/not authorized/i) }],
    });
    expect((await sink.healthCheck()).healthy).toBe(true);
  });

  it("bounds a publish the broker never confirms and reports only what is unconfirmed", async () => {
    const broker = await startBroker({
      authorizePublish: (_client, packet, done) => {
        if (!packet.topic.endsWith("/stuck")) done(null);
      },
    });
    const sink = await connectSink({
      url: mqttUrl(broker),
      topic: "v/{id}",
      publishTimeoutMs: 200,
      reconnectPeriodMs: 20,
    });
    const result = await sink.publishUpdates([at("a"), at("stuck")]);
    expect(result).toEqual({
      attempted: 2,
      succeeded: 1,
      failures: [{ itemId: "stuck", error: "not confirmed within 200ms" }],
    });
    await healthy(sink);
  });

  it("gives up on a server that accepts the socket but never answers", async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.resume();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => {
      for (const socket of sockets) socket.destroy();
      server.close();
    });
    const start = Date.now();
    const port = (server.address() as AddressInfo).port;
    await expect(
      new MqttSink().connect({ url: `mqtt://127.0.0.1:${port}`, connectTimeoutMs: 100 })
    ).rejects.toThrow(/no answer from the broker within 100ms/);
    expect(Date.now() - start).toBeLessThan(2_000);
    await vi.waitFor(() => expect(sockets[0].destroyed).toBe(true));
  });

  it("names the broker and the cause when nothing listens", async () => {
    const broker = await startBroker();
    await broker.stop();
    await expect(new MqttSink().connect({ url: mqttUrl(broker) })).rejects.toThrow(
      `cannot connect to mqtt://127.0.0.1:${broker.port}: connect ECONNREFUSED`
    );
  });

  it("authenticates, and leaves the password out of a refusal", async () => {
    const broker = await startBroker({
      authenticate: (_client, username, password, done) =>
        done(null, username === "sim" && password?.toString() === "right-pass"),
    });
    const base = { url: mqttUrl(broker), username: "sim" };
    await connectSink({ ...base, password: "right-pass" });

    const error = await new MqttSink().connect({ ...base, password: "wrong-pass" }).then(
      () => null,
      (err: Error) => err
    );
    expect(error?.message).toMatch(/not authorized/i);
    expect(`${error?.message} ${error?.stack} ${JSON.stringify(error)}`).not.toContain(
      "wrong-pass"
    );
  });

  it("throws and reports unhealthy when not connected", async () => {
    const sink = new MqttSink();
    await expect(sink.publishUpdates([at("v1")])).rejects.toThrow("MQTT sink not connected");
    expect(await sink.healthCheck()).toEqual({ healthy: false, message: "not connected" });
    await expect(sink.disconnect()).resolves.toBeUndefined();
  });

  it("reports a half-open connection as unhealthy", async () => {
    const broker = await startBroker();
    const sink = await connectSink({ url: mqttUrl(broker) });
    // The TCP connection stays up, but nothing the broker says arrives any more.
    for (const socket of broker.sockets) socket.write = () => true;
    const health = await sink.healthCheck();
    expect(health).toMatchObject({ healthy: false, message: "no ping response within 3000ms" });
  });
});

describe("MqttSink broker loss and return", () => {
  it("fails fast while the broker is away, reconnects by itself, and replays nothing", async () => {
    const first = await startBroker();
    const sink = await connectSink({ url: mqttUrl(first), reconnectPeriodMs: 20, topic: "{id}" });
    await sink.publishUpdates([at("before")]);

    await first.stop();
    await vi.waitFor(async () => expect((await sink.healthCheck()).healthy).toBe(false));
    await expect(sink.publishUpdates([at("during")])).rejects.toThrow("MQTT sink not connected");

    const second = await startBroker({ port: first.port });
    await healthy(sink);
    expect(await sink.publishUpdates([at("after")])).toMatchObject({ succeeded: 1 });
    expect(second.topics()).toEqual(["after"]);
  });

  it("rejects a QoS 1 publish cut off by the broker and does not send it later", async () => {
    const first = await startBroker({ authorizePublish: () => {} });
    const sink = await connectSink({ url: mqttUrl(first), reconnectPeriodMs: 20, topic: "{id}" });
    const publishing = sink.publishUpdates([at("cut")]);
    const outcome = expect(publishing).rejects.toThrow(/0 of 1 MQTT updates delivered/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await first.stop();
    await outcome;

    const second = await startBroker({ port: first.port });
    await healthy(sink);
    await sink.publishUpdates([at("next")]);
    expect(second.topics()).toEqual(["next"]);
  });

  it("works with the breaker, the reconnect sweep and the outbox", async () => {
    const first = await startBroker();
    const manager = new PluginManager();
    manager.registerSink("mqtt", () => new MqttSink());
    manager.setDeliveryOptions({
      outbox: { enabled: true },
      breaker: { enabled: true, failureThreshold: 2, cooldownMs: 60_000 },
    });
    cleanups.push(() => manager.shutdown());
    await manager.addSink("mqtt", { url: mqttUrl(first), topic: "{id}", reconnectPeriodMs: 0 });

    await first.stop();
    const results = [];
    for (const id of ["a", "b", "c"]) results.push(await manager.publishToSinks([at(id)]));
    expect(results.map((r) => r.status)).toEqual(["failure", "failure", "failure"]);
    expect(results[2].sinks[0].error).toContain("circuit breaker open");
    expect(await manager.reconnectUnhealthySinks()).toEqual([]);

    const second = await startBroker({ port: first.port });
    expect(await manager.reconnectUnhealthySinks()).toEqual(["mqtt"]);
    expect(second.topics()).toEqual(["a", "b", "c"]);
    expect(manager.getPendingOutbox()).toEqual({});
    expect((await manager.publishToSinks([at("d")])).status).toBe("success");
  });
});

describe("MqttSink with the broker down at startup", () => {
  it("connects and delivers the buffered updates once the broker is up", async () => {
    const first = await startBroker();
    await first.stop();
    const manager = new PluginManager();
    manager.registerSink("mqtt", () => new MqttSink());
    manager.setDeliveryOptions({ outbox: { enabled: true } });
    cleanups.push(() => manager.shutdown());

    expect(await manager.startSink("mqtt", { url: mqttUrl(first), topic: "{id}" })).not.toBeNull();
    expect((await manager.publishToSinks([at("a")])).status).toBe("failure");

    const second = await startBroker({ port: first.port });
    expect(await manager.reconnectUnhealthySinks()).toEqual(["mqtt"]);
    expect(second.topics()).toEqual(["a"]);
    expect((await manager.getStatus()).sinks).toEqual([{ type: "mqtt", healthy: true }]);
  });
});

describe("MqttSink availability and disconnect", () => {
  const topic = "moveet/adapter/availability";
  const statuses = (broker: Awaited<ReturnType<typeof startBroker>>) =>
    broker.on(topic).map((m) => `${m.payload}${m.retain ? " retained" : ""}`);

  it.each(["3.1.1", "5"])("announces itself and leaves a last will (MQTT %s)", async (version) => {
    const broker = await startBroker();
    await connectSink({
      url: mqttUrl(broker),
      protocolVersion: version,
      availabilityTopic: topic,
      reconnectPeriodMs: 0,
    });
    expect(statuses(broker)).toEqual(["online retained"]);

    // Cut the network without a DISCONNECT, as a crash would.
    for (const socket of broker.sockets) socket.destroy();
    await vi.waitFor(() =>
      expect(statuses(broker)).toEqual(["online retained", "offline retained"])
    );
  });

  it("says offline itself on a clean disconnect and does not come back", async () => {
    const broker = await startBroker();
    const sink = await connectSink({
      url: mqttUrl(broker),
      availabilityTopic: topic,
      reconnectPeriodMs: 10,
    });
    const publishing = sink.publishUpdates([at("last")]);
    await sink.disconnect();
    expect(await publishing).toMatchObject({ succeeded: 1 });
    await vi.waitFor(() => expect(broker.aedes.connectedClients).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // One "offline", not two: DISCONNECT makes the broker discard the will.
    expect(statuses(broker)).toEqual(["online retained", "offline retained"]);
    expect(broker.aedes.connectedClients).toBe(0);
  });

  it("says online again after the broker returns", async () => {
    const first = await startBroker();
    const sink = await connectSink({
      url: mqttUrl(first),
      availabilityTopic: topic,
      reconnectPeriodMs: 20,
    });
    await first.stop();
    const second = await startBroker({ port: first.port });
    await healthy(sink);
    expect(statuses(second)).toEqual(["online retained"]);
  });

  it.each([
    ["the same client id", {}],
    ["another client id", { clientId: "renamed" }],
  ])("stays online when the sink is replaced at runtime with %s", async (_name, change) => {
    const broker = await startBroker();
    const clients: Client[] = [];
    broker.aedes.on("clientReady", (client) => void clients.push(client));
    const manager = new PluginManager();
    manager.registerSink("mqtt", () => new MqttSink());
    cleanups.push(() => manager.shutdown());
    const config = { url: mqttUrl(broker), availabilityTopic: topic, reconnectPeriodMs: 10 };

    await manager.addSink("mqtt", config);
    await manager.addSink("mqtt", { ...config, ...change });
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(clients).toHaveLength(2);
    expect(broker.aedes.connectedClients).toBe(1);
    expect(statuses(broker).at(-1)).toBe("online retained");
    expect((await manager.publishToSinks([at("v1")])).status).toBe("success");
  });

  it("stops a reconnect attempt that is still running", async () => {
    const broker = await startBroker();
    const sink = await connectSink({ url: mqttUrl(broker), reconnectPeriodMs: 10 });
    await broker.stop();
    await vi.waitFor(async () => expect((await sink.healthCheck()).healthy).toBe(false));
    await sink.disconnect();
    const second = await startBroker({ port: broker.port });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(second.aedes.connectedClients).toBe(0);
  });
});

function hasOpenssl(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Throwaway CA plus one leaf cert for 127.0.0.1, made at run time so no key is committed. */
function makeCerts() {
  const dir = mkdtempSync(join(tmpdir(), "moveet-mqtt-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  const newKey = ["req", "-newkey", "rsa:2048", "-nodes"];
  run(
    ...newKey,
    "-x509",
    "-days",
    "1",
    "-subj",
    "/CN=test-ca",
    "-keyout",
    "ca.key",
    "-out",
    "ca.pem"
  );
  run(
    ...newKey,
    "-x509",
    "-days",
    "1",
    "-subj",
    "/CN=localhost",
    "-CA",
    "ca.pem",
    "-CAkey",
    "ca.key",
    "-addext",
    "subjectAltName=IP:127.0.0.1",
    "-addext",
    "basicConstraints=critical,CA:FALSE",
    "-keyout",
    "leaf.key",
    "-out",
    "leaf.pem"
  ); // prettier-ignore
  const path = (name: string) => join(dir, name);
  return {
    path,
    server: {
      key: readFileSync(path("leaf.key")),
      cert: readFileSync(path("leaf.pem")),
      ca: readFileSync(path("ca.pem")),
    },
  };
}

describe("MqttSink transports", () => {
  it("connects over ws:// with a path", async () => {
    const broker = await startBroker({ transport: "ws" });
    const sink = await connectSink({ url: `ws://127.0.0.1:${broker.port}/mqtt` });
    expect(await sink.publishUpdates([at("v1")])).toMatchObject({ succeeded: 1 });
  });

  it.runIf(hasOpenssl()).each([
    ["mqtts", "tls"],
    ["wss", "wss"],
  ] as const)("does mutual TLS over %s:// and refuses an unknown CA", async (scheme, transport) => {
    const certs = makeCerts();
    const broker = await startBroker({ transport, tls: { ...certs.server, requestCert: true } });
    const url = `${scheme}://127.0.0.1:${broker.port}`;

    const sink = await connectSink({
      url,
      tlsCa: certs.path("ca.pem"),
      tlsCert: certs.path("leaf.pem"),
      tlsKey: readFileSync(certs.path("leaf.key"), "utf8"),
    });
    expect(await sink.publishUpdates([at("v1")])).toMatchObject({ succeeded: 1 });

    await expect(new MqttSink().connect({ url })).rejects.toThrow(/certificate/i);
    // Trusted, but without the client certificate the server asks for.
    await expect(
      new MqttSink().connect({ url, tlsCa: certs.path("ca.pem"), connectTimeoutMs: 1_000 })
    ).rejects.toThrow(/cannot connect/);
  });

  it.runIf(hasOpenssl())("skips verification only when told to", async () => {
    const certs = makeCerts();
    const broker = await startBroker({ transport: "tls", tls: certs.server });
    const url = `mqtts://127.0.0.1:${broker.port}`;
    const sink = await connectSink({ url, tlsRejectUnauthorized: "false" });
    expect((await sink.healthCheck()).healthy).toBe(true);
  });
});

describe("MqttSink configuration", () => {
  const url = "mqtt://localhost";

  it.each([
    [{}, /requires url/],
    [{ url: "nonsense" }, /not a valid URL/],
    [{ url: "http://localhost" }, /must start with/],
    [{ url: "mqtt://user:hunter2@localhost" }, /username and password fields/],
    [{ url, protocolVersion: "3.1" }, /protocolVersion/],
    [{ url, qos: 3 }, /qos/],
    [{ url, password: "x" }, /needs a username/],
    [{ url, topic: "a/#" }, /wildcard/],
    [{ url, topic: "a/{id" }, /brace/],
    [{ url, availabilityTopic: "a/{id}" }, /availabilityTopic/],
    [{ url, tlsCa: "/ca.pem" }, /mqtts:/],
    [{ url: "mqtts://localhost", tlsCert: "/c.pem" }, /set together/],
    [{ url, maxInflight: 0 }, /maxInflight/],
    [{ url, publishTimeoutMs: "soon" }, /publishTimeoutMs/],
    [{ url, payloadTemplate: "{" }, /payloadTemplate/],
  ])("refuses %o", async (config, message) => {
    const sink = new MqttSink();
    expect(sink.validateConfig(config)).toEqual([expect.stringMatching(message)]);
    await expect(sink.connect(config)).rejects.toThrow(message);
    expect(sink.validateConfig(config)[0]).not.toContain("hunter2");
  });

  it("does not echo a key that is neither PEM nor a file", async () => {
    const config = { url: "mqtts://localhost", tlsCert: "MIIEcert", tlsKey: "MIIEkey" };
    await expect(new MqttSink().connect(config)).rejects.toThrow(/tlsCert is neither/);
    await expect(new MqttSink().connect(config)).rejects.not.toThrow(/MIIE/);
  });

  it("redacts every secret in the config it reports", async () => {
    const broker = await startBroker();
    const manager = new PluginManager();
    manager.registerSink("mqtt", () => new MqttSink());
    cleanups.push(() => manager.shutdown());
    const secrets = { password: "s3cret", tlsKeyPassphrase: "s3cret" };
    await manager.addSink("mqtt", { url: mqttUrl(broker), username: "sim", ...secrets });
    expect(JSON.stringify(manager.getSafeConfig())).not.toContain("s3cret");
    const types = Object.fromEntries(new MqttSink().configSchema.map((f) => [f.name, f.type]));
    expect(types).toMatchObject({
      password: "password",
      tlsKey: "password",
      tlsKeyPassphrase: "password",
    });
  });

  it("hides and restores every kind of secret an mqtt config can hold", () => {
    const schema = new MqttSink().configSchema;
    const stored = {
      url: "wss://sim:url-pass@broker.example/mqtt?token=query-pass",
      username: "sim",
      password: "field-pass",
      tlsKey: "-----BEGIN PRIVATE KEY-----\nkey-pass\n-----END PRIVATE KEY-----",
      tlsKeyPassphrase: "phrase-pass",
      topic: "v/{id}",
      keepaliveSeconds: 30,
    };
    const redacted = redactConfig(stored, schema);
    expect(JSON.stringify(redacted)).not.toMatch(/-pass/);
    expect(redacted).toMatchObject({ username: "sim", topic: "v/{id}", keepaliveSeconds: 30 });
    expect(redacted.url).toContain("broker.example/mqtt");
    expect(restoreRedactedConfig({ ...redacted, topic: "w/{id}" }, stored, schema)).toEqual({
      ...stored,
      topic: "w/{id}",
    });
  });

  it("reconnects with the stored password when the redacted config is posted back", async () => {
    const broker = await startBroker({
      authenticate: (_client, _username, password, done) =>
        done(null, password?.toString() === "stored-pass"),
    });
    const other = await startBroker();
    const manager = new PluginManager();
    manager.registerSink("mqtt", () => new MqttSink());
    cleanups.push(() => manager.shutdown());
    const config = { url: mqttUrl(broker), username: "sim", password: "stored-pass" };
    await manager.startSink("mqtt", { ...config, topic: "{id}" });

    const shown = manager.getSafeConfig().sinkConfig.mqtt;
    expect(shown.password).toBe("••••••");
    await manager.addSink("mqtt", { ...shown, topic: "v/{id}" });
    expect(manager.getConfig().sinkConfig.mqtt).toEqual({ ...config, topic: "v/{id}" });
    expect((await manager.publishToSinks([at("a")])).status).toBe("success");
    expect(broker.topics()).toEqual(["v/a"]);

    await expect(manager.addSink("mqtt", { ...shown, url: mqttUrl(other) })).rejects.toThrow(
      /"url" changed/
    );
    expect(other.aedes.connectedClients).toBe(0);
  });

  it("does not echo credentials put in the url", () => {
    const manager = new PluginManager();
    manager.registerSink("mqtt", () => new MqttSink());
    const config = { url: "mqtt://sim:url-pass@localhost" };
    const report = manager.validateConfig({ sinks: [{ type: "mqtt", config }] });
    expect(report.valid).toBe(false);
    expect(JSON.stringify(report)).not.toContain("url-pass");
  });

  it("is checked beyond field types when a plugin set is validated", () => {
    const manager = new PluginManager();
    manager.registerSink("mqtt", () => new MqttSink());
    const validate = (config: PluginConfig) =>
      validatePluginSet({ sinks: [{ type: "mqtt", config }] }, manager.registry);

    expect(validate({ url, topic: "fleet/+" })).toMatchObject({
      valid: false,
      errors: ["sink(mqtt): MQTT sink: topic must not contain the wildcards + or #"],
      wouldActivate: { sinks: [] },
    });
    // Schema errors already explain themselves; the plugin check is not added on top.
    expect(validate({}).errors).toHaveLength(1);
    expect(validate({ url })).toMatchObject({ valid: true, errors: [], warnings: [] });
  });
});
