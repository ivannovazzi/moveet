import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Runs the real entry point as a process, because `startup()` decides what
 * happens to a plugin that cannot connect or is configured wrongly.
 */

const APP_DIR = fileURLToPath(new URL("../..", import.meta.url));

/** A port that was free a moment ago, so connecting to it is refused. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

let child: ChildProcess | null = null;

async function startAdapter(env: Record<string, string>) {
  const port = await freePort();
  let output = "";
  const started = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: APP_DIR,
    env: {
      PATH: process.env.PATH ?? "",
      PORT: String(port),
      SOURCE_TYPE: "static",
      SOURCE_CONFIG: "{}",
      ...env,
    },
  });
  child = started;
  started.stdout.on("data", (data) => {
    output += data;
  });
  started.stderr.on("data", (data) => {
    output += data;
  });
  const exited = new Promise<number | null>((resolve) => started.once("exit", resolve));
  const request = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return {
    exited,
    output: () => output,
    request,
    ready: () => vi.waitFor(() => request("/health"), { timeout: 20_000, interval: 100 }),
  };
}

afterEach(async () => {
  const running = child;
  child = null;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const gone = new Promise((resolve) => running.once("exit", resolve));
  running.kill("SIGKILL");
  await gone;
});

describe("adapter startup", () => {
  it("keeps a sink whose backend is down, reports it, and buffers for it", async () => {
    const adapter = await startAdapter({
      SINK_TYPES: "console,mqtt",
      SINK_MQTT_CONFIG: JSON.stringify({ url: `mqtt://127.0.0.1:${await freePort()}` }),
      SINK_OUTBOX_ENABLED: "true",
    });
    await adapter.ready();

    const health = await adapter.request("/health");
    expect(health.body.sinks).toEqual([
      { type: "console", healthy: true },
      { type: "mqtt", healthy: false, message: expect.stringContaining("ECONNREFUSED") },
    ]);
    const config = await adapter.request("/config");
    expect(config.body.activeSinks).toEqual(["console", "mqtt"]);
    expect(config.body.status.sinks[1]).toMatchObject({ type: "mqtt", healthy: false });

    const sync = await adapter.request("/sync", "POST", {
      vehicles: [{ id: "v1", latitude: -1.3, longitude: 36.8 }],
    });
    expect(sync.body.status).toBe("partial");
    expect(sync.body.sinks[1]).toMatchObject({ type: "mqtt", success: false, buffered: 1 });

    await adapter.request("/config/sinks/mqtt", "DELETE");
    expect((await adapter.request("/health")).body.sinks).toEqual([
      { type: "console", healthy: true },
    ]);
  }, 30_000);

  it.each([
    ["mqtt", { url: "mqtt://localhost", topic: "fleet/#" }, /wildcard/],
    ["redpanda", { brokers: "localhost:1", payloadTemplate: "[]" }, /payloadTemplate/],
    ["redis_streams", { stream: "s:{id" }, /brace/],
    ["rabbitmq", { url: "amqp://localhost", routingKey: "v.#" }, /wildcards/],
    ["nats", { servers: "localhost", subject: "v.>" }, /wildcards/],
    ["postgres", { host: "localhost", table: "a b" }, /table must consist of/],
    ["webhook", { url: "http://localhost", headers: [] }, /headers must be a JSON object/],
  ])(
    "refuses to start with a malformed %s sink",
    async (type, config, message) => {
      const adapter = await startAdapter({
        SINK_TYPES: type,
        [`SINK_${type.toUpperCase()}_CONFIG`]: JSON.stringify(config),
      });
      // An adapter that starts anyway would never exit.
      const code = await Promise.race([adapter.exited, adapter.ready().then(() => "started")]);
      expect(code).toBe(1);
      expect(adapter.output()).toMatch(message);
    },
    30_000
  );
});
