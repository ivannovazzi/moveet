import { describe, it, expect, vi, beforeEach } from "vitest";
import { PluginManager } from "./manager";
import type { DataSource, DataSink, IngestResult, PublishResult } from "./types";
import type { VehicleUpdate } from "../types";

/** Narrows the realism-disabled publish path to its synchronous PublishResult. */
function assertPublishResult(result: IngestResult): asserts result is PublishResult {
  expect(result.status).not.toBe("accepted");
}

function createMockSource(overrides?: Partial<DataSource>): DataSource {
  return {
    type: "mock",
    name: "Mock Source",
    configSchema: [],
    connect: vi.fn(),
    disconnect: vi.fn(),
    getVehicles: vi.fn().mockResolvedValue([{ id: "v1", name: "V1", position: [36.8, -1.28] }]),
    healthCheck: vi.fn().mockResolvedValue({ healthy: true }),
    ...overrides,
  };
}

function createMockSink(overrides?: Partial<DataSink>): DataSink {
  return {
    type: "mock",
    name: "Mock Sink",
    configSchema: [],
    connect: vi.fn(),
    disconnect: vi.fn(),
    publishUpdates: vi.fn().mockResolvedValue(undefined),
    healthCheck: vi.fn().mockResolvedValue({ healthy: true }),
    ...overrides,
  };
}

describe("PluginManager", () => {
  let manager: PluginManager;

  beforeEach(() => {
    manager = new PluginManager();
  });

  describe("source management", () => {
    it("registers and sets a source", async () => {
      const source = createMockSource();
      manager.registerSource("mock", () => source);

      await manager.setSource("mock", { count: 10 });

      expect(source.connect).toHaveBeenCalledWith({ count: 10 });
      const vehicles = await manager.getVehicles();
      expect(vehicles).toHaveLength(1);
    });

    it("throws on unknown source type", async () => {
      await expect(manager.setSource("unknown", {})).rejects.toThrow(
        "Unknown source type: unknown"
      );
    });

    it("disconnects previous source when setting new one", async () => {
      const source1 = createMockSource();
      const source2 = createMockSource({ type: "mock2" });

      manager.registerSource("mock1", () => source1);
      manager.registerSource("mock2", () => source2);

      await manager.setSource("mock1", {});
      await manager.setSource("mock2", {});

      expect(source1.disconnect).toHaveBeenCalled();
    });

    it("returns empty array when no source set", async () => {
      const vehicles = await manager.getVehicles();
      expect(vehicles).toEqual([]);
    });
  });

  describe("sink management", () => {
    it("registers and adds a sink", async () => {
      const sink = createMockSink();
      manager.registerSink("mock", () => sink);

      await manager.addSink("mock", { verbose: true });

      expect(sink.connect).toHaveBeenCalledWith({ verbose: true });
    });

    it("throws on unknown sink type", async () => {
      await expect(manager.addSink("unknown", {})).rejects.toThrow("Unknown sink type: unknown");
    });

    it("lists the valid sink types in the unknown-sink error", async () => {
      manager.registerSink("mock", () => createMockSink());
      manager.registerSink("other", () => createMockSink());

      await expect(manager.addSink("unknown", {})).rejects.toThrow(
        "Unknown sink type: unknown (valid types: mock, other)"
      );
    });

    it("replaces existing sink of same type", async () => {
      const sink1 = createMockSink();
      const sink2 = createMockSink();

      let callCount = 0;
      manager.registerSink("mock", () => (callCount++ === 0 ? sink1 : sink2));

      await manager.addSink("mock", {});
      await manager.addSink("mock", {});

      expect(sink1.disconnect).toHaveBeenCalled();
    });

    it("removes a sink", async () => {
      const sink = createMockSink();
      manager.registerSink("mock", () => sink);

      await manager.addSink("mock", {});
      await manager.removeSink("mock");

      expect(sink.disconnect).toHaveBeenCalled();
      const config = manager.getConfig();
      expect(config.activeSinks).not.toContain("mock");
    });

    it("publishes updates to all active sinks", async () => {
      const sink1 = createMockSink({ type: "s1" });
      const sink2 = createMockSink({ type: "s2" });

      manager.registerSink("s1", () => sink1);
      manager.registerSink("s2", () => sink2);

      await manager.addSink("s1", {});
      await manager.addSink("s2", {});

      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      await manager.publishUpdates(updates);

      expect(sink1.publishUpdates).toHaveBeenCalledWith(updates);
      expect(sink2.publishUpdates).toHaveBeenCalledWith(updates);
    });

    it("continues publishing even if one sink errors", async () => {
      const failSink = createMockSink({
        type: "fail",
        publishUpdates: vi.fn().mockRejectedValue(new Error("fail")),
      });
      const okSink = createMockSink({ type: "ok" });

      manager.registerSink("fail", () => failSink);
      manager.registerSink("ok", () => okSink);

      await manager.addSink("fail", {});
      await manager.addSink("ok", {});

      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      await manager.publishUpdates(updates);

      expect(okSink.publishUpdates).toHaveBeenCalledWith(updates);
    });
  });

  describe("status and config", () => {
    it("reports status with source and sinks health", async () => {
      const source = createMockSource();
      const sink = createMockSink();

      manager.registerSource("mock", () => source);
      manager.registerSink("mock", () => sink);

      await manager.setSource("mock", {});
      await manager.addSink("mock", {});

      const status = await manager.getStatus();
      expect(status.source).toMatchObject({ type: "mock", healthy: true });
      expect(status.sinks).toEqual([expect.objectContaining({ type: "mock", healthy: true })]);
    });

    it("reports null source when none set", async () => {
      const status = await manager.getStatus();
      expect(status.source).toBeNull();
    });

    it("getConfig returns active source and sinks", async () => {
      const source = createMockSource();
      const sink = createMockSink();

      manager.registerSource("mock", () => source);
      manager.registerSink("mock", () => sink);

      await manager.setSource("mock", { foo: "bar" });
      await manager.addSink("mock", { baz: 1 });

      const config = manager.getConfig();
      expect(config.activeSource).toBe("mock");
      expect(config.activeSinks).toEqual(["mock"]);
      expect(config.sourceConfig.mock).toEqual({ foo: "bar" });
      expect(config.sinkConfig.mock).toEqual({ baz: 1 });
    });
  });

  // === Issue .4: publish result reporting ===

  describe("publish result reporting", () => {
    it("returns success when all sinks succeed", async () => {
      const sink1 = createMockSink({ type: "s1" });
      const sink2 = createMockSink({ type: "s2" });
      manager.registerSink("s1", () => sink1);
      manager.registerSink("s2", () => sink2);
      await manager.addSink("s1", {});
      await manager.addSink("s2", {});

      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      const result = await manager.publishUpdates(updates);
      assertPublishResult(result);

      expect(result.status).toBe("success");
      expect(result.sinks).toEqual([
        { type: "s1", success: true },
        { type: "s2", success: true },
      ]);
    });

    it("returns partial when some sinks fail", async () => {
      const failSink = createMockSink({
        type: "fail",
        publishUpdates: vi.fn().mockRejectedValue(new Error("network error")),
      });
      const okSink = createMockSink({ type: "ok" });
      manager.registerSink("fail", () => failSink);
      manager.registerSink("ok", () => okSink);
      await manager.addSink("fail", {});
      await manager.addSink("ok", {});

      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      const result = await manager.publishUpdates(updates);
      assertPublishResult(result);

      expect(result.status).toBe("partial");
      expect(result.sinks).toContainEqual({
        type: "fail",
        success: false,
        error: "network error",
      });
      expect(result.sinks).toContainEqual({ type: "ok", success: true });
    });

    it("returns failure when all sinks fail", async () => {
      const fail1 = createMockSink({
        type: "f1",
        publishUpdates: vi.fn().mockRejectedValue(new Error("err1")),
      });
      const fail2 = createMockSink({
        type: "f2",
        publishUpdates: vi.fn().mockRejectedValue(new Error("err2")),
      });
      manager.registerSink("f1", () => fail1);
      manager.registerSink("f2", () => fail2);
      await manager.addSink("f1", {});
      await manager.addSink("f2", {});

      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      const result = await manager.publishUpdates(updates);
      assertPublishResult(result);

      expect(result.status).toBe("failure");
      expect(result.sinks).toContainEqual({
        type: "f1",
        success: false,
        error: "err1",
      });
      expect(result.sinks).toContainEqual({
        type: "f2",
        success: false,
        error: "err2",
      });
    });

    it("returns success with empty sinks when none configured", async () => {
      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      const result = await manager.publishUpdates(updates);
      assertPublishResult(result);

      expect(result.status).toBe("success");
      expect(result.sinks).toEqual([]);
    });
  });

  // === Issue .5: health diagnostics ===

  describe("health diagnostics", () => {
    it("exposes diagnostic message from source health check", async () => {
      const source = createMockSource({
        healthCheck: vi.fn().mockResolvedValue({ healthy: false, message: "connection refused" }),
      });
      manager.registerSource("mock", () => source);
      await manager.setSource("mock", {});

      const status = await manager.getStatus();

      expect(status.source).toEqual({
        type: "mock",
        healthy: false,
        message: "connection refused",
      });
    });

    it("exposes diagnostic message from sink health check", async () => {
      const sink = createMockSink({
        healthCheck: vi.fn().mockResolvedValue({ healthy: true, message: "reachable" }),
      });
      manager.registerSink("mock", () => sink);
      await manager.addSink("mock", {});

      const status = await manager.getStatus();

      expect(status.sinks).toEqual([{ type: "mock", healthy: true, message: "reachable" }]);
    });

    it("captures error message when health check throws", async () => {
      const source = createMockSource({
        healthCheck: vi.fn().mockRejectedValue(new Error("timeout")),
      });
      manager.registerSource("mock", () => source);
      await manager.setSource("mock", {});

      const status = await manager.getStatus();

      expect(status.source).toEqual({
        type: "mock",
        healthy: false,
        message: "timeout",
      });
    });
  });

  describe("atomic reconfiguration", () => {
    it("preserves active source when replacement fails to connect", async () => {
      const goodSource = createMockSource();
      const badSource = createMockSource({
        connect: vi.fn().mockRejectedValue(new Error("connection refused")),
      });

      manager.registerSource("good", () => goodSource);
      manager.registerSource("bad", () => badSource);

      await manager.setSource("good", {});

      await expect(manager.setSource("bad", {})).rejects.toThrow("connection refused");

      // Original source should still be active and NOT disconnected
      expect(goodSource.disconnect).not.toHaveBeenCalled();
      const vehicles = await manager.getVehicles();
      expect(vehicles).toHaveLength(1);

      // Config should still reflect the good source
      const config = manager.getConfig();
      expect(config.activeSource).toBe("good");
    });

    it("preserves active sink when replacement fails to connect", async () => {
      const goodSink = createMockSink();
      const badSink = createMockSink({
        connect: vi.fn().mockRejectedValue(new Error("auth failed")),
      });

      let callCount = 0;
      manager.registerSink("mock", () => (callCount++ === 0 ? goodSink : badSink));

      await manager.addSink("mock", {});

      await expect(manager.addSink("mock", { bad: true })).rejects.toThrow("auth failed");

      // Original sink should still be active and NOT disconnected
      expect(goodSink.disconnect).not.toHaveBeenCalled();

      // Original sink should still receive updates
      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      await manager.publishUpdates(updates);
      expect(goodSink.publishUpdates).toHaveBeenCalledWith(updates);
    });

    it("still replaces source successfully when old disconnect fails", async () => {
      const oldSource = createMockSource({
        disconnect: vi.fn().mockRejectedValue(new Error("disconnect error")),
      });
      const newSource = createMockSource({
        type: "new",
        getVehicles: vi
          .fn()
          .mockResolvedValue([{ id: "v2", name: "V2", status: "ONLINE", position: [36.8, -1.28] }]),
      });

      manager.registerSource("old", () => oldSource);
      manager.registerSource("new", () => newSource);

      await manager.setSource("old", {});
      // The disconnect of old may fail, but new source should still be active
      await manager.setSource("new", {});

      const vehicles = await manager.getVehicles();
      expect(vehicles).toHaveLength(1);
      expect(vehicles[0].id).toBe("v2");
    });
  });

  describe("shutdown", () => {
    it("disconnects source and all sinks", async () => {
      const source = createMockSource();
      const sink1 = createMockSink({ type: "s1" });
      const sink2 = createMockSink({ type: "s2" });

      manager.registerSource("mock", () => source);
      manager.registerSink("s1", () => sink1);
      manager.registerSink("s2", () => sink2);

      await manager.setSource("mock", {});
      await manager.addSink("s1", {});
      await manager.addSink("s2", {});

      await manager.shutdown();

      expect(source.disconnect).toHaveBeenCalled();
      expect(sink1.disconnect).toHaveBeenCalled();
      expect(sink2.disconnect).toHaveBeenCalled();
    });
  });

  describe("broken disconnects and concurrent changes", () => {
    const dead = () => vi.fn().mockRejectedValue(new Error("Connection is closed."));

    it("replaces a sink whose disconnect fails, so a dead broker can recover", async () => {
      const old = createMockSink({
        disconnect: dead(),
        healthCheck: vi.fn().mockResolvedValue({ healthy: false }),
      });
      const fresh = createMockSink();
      const queue = [old, fresh];
      manager.registerSink("mock", () => queue.shift()!);
      await manager.addSink("mock", {});

      expect(await manager.reconnectUnhealthySinks()).toEqual(["mock"]);
      await manager.publishUpdates([{ id: "v1", latitude: 1, longitude: 2 }]);

      expect(fresh.publishUpdates).toHaveBeenCalled();
      expect(old.publishUpdates).not.toHaveBeenCalled();
    });

    it("removes a sink whose disconnect fails", async () => {
      manager.registerSink("mock", () => createMockSink({ disconnect: dead() }));
      await manager.addSink("mock", {});
      await manager.removeSink("mock");
      expect(manager.getConfig().activeSinks).toEqual([]);
      expect((await manager.getStatus()).sinks).toEqual([]);
    });

    it("disconnects every sink on shutdown even when one fails", async () => {
      const other = createMockSink();
      manager.registerSource("src", () => createMockSource({ disconnect: dead() }));
      manager.registerSink("a", () => createMockSink({ disconnect: dead() }));
      manager.registerSink("b", () => other);
      await manager.setSource("src", {});
      await manager.addSink("a", {});
      await manager.addSink("b", {});
      await expect(manager.shutdown()).resolves.toBeUndefined();
      expect(other.disconnect).toHaveBeenCalled();
    });

    it("does not bring back a sink removed while the sweep was reconnecting it", async () => {
      let finishConnect: () => void = () => {};
      const old = createMockSink({ healthCheck: vi.fn().mockResolvedValue({ healthy: false }) });
      const fresh = createMockSink({
        connect: vi.fn(() => new Promise<void>((resolve) => (finishConnect = resolve))),
      });
      const queue = [old, fresh];
      manager.registerSink("mock", () => queue.shift()!);
      await manager.addSink("mock", {});

      const sweep = manager.reconnectUnhealthySinks();
      await vi.waitFor(() => expect(fresh.connect).toHaveBeenCalled());
      await manager.removeSink("mock");
      finishConnect();

      expect(await sweep).toEqual([]);
      expect(fresh.disconnect).toHaveBeenCalled();
      expect((await manager.getStatus()).sinks).toEqual([]);
    });

    it("keeps a sink reconfigured by the user while the sweep was reconnecting it", async () => {
      let finishConnect: () => void = () => {};
      const old = createMockSink({ healthCheck: vi.fn().mockResolvedValue({ healthy: false }) });
      const swept = createMockSink({
        connect: vi.fn(() => new Promise<void>((resolve) => (finishConnect = resolve))),
      });
      const chosen = createMockSink();
      const queue = [old, swept, chosen];
      manager.registerSink("mock", () => queue.shift()!);
      await manager.addSink("mock", { url: "old" });

      const sweep = manager.reconnectUnhealthySinks();
      await vi.waitFor(() => expect(swept.connect).toHaveBeenCalled());
      await manager.addSink("mock", { url: "new" });
      finishConnect();
      await sweep;

      expect(manager.getConfig().sinkConfig.mock).toEqual({ url: "new" });
      expect(swept.disconnect).toHaveBeenCalled();
      expect(chosen.disconnect).not.toHaveBeenCalled();
    });
  });

  describe("plugins that cannot connect at startup", () => {
    const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];

    /** A sink type whose backend is down until `up` is set. */
    function registerFlaky() {
      const backend = { up: false, error: "broker down", instances: [] as DataSink[] };
      manager.registerSink("rp", () => {
        const sink = createMockSink({
          type: "rp",
          connect: vi.fn(async () => {
            if (!backend.up) throw new Error(backend.error);
          }),
        });
        backend.instances.push(sink);
        return sink;
      });
      return backend;
    }

    it("lists the sink as active and unhealthy, with the reason", async () => {
      const backend = registerFlaky();
      const error = await manager.startSink("rp", { topic: "t" });

      expect(error?.message).toBe("broker down");
      expect(manager.getConfig()).toMatchObject({
        activeSinks: ["rp"],
        sinkConfig: { rp: { topic: "t" } },
      });
      const [status] = (await manager.getStatus()).sinks;
      expect(status).toEqual({ type: "rp", healthy: false, message: "not connected: broker down" });

      backend.error = "topic missing";
      await manager.reconnectUnhealthySinks();
      expect((await manager.getStatus()).sinks[0].message).toBe("not connected: topic missing");
    });

    it("connects in the sweep, then closes the breaker and drains the outbox", async () => {
      manager.setDeliveryOptions({
        outbox: { enabled: true },
        breaker: { failureThreshold: 2, cooldownMs: 60_000 },
      });
      const backend = registerFlaky();
      await manager.startSink("rp", { topic: "t" });

      for (let i = 0; i < 3; i++) await manager.publishToSinks(updates);
      const skipped = await manager.publishToSinks(updates);
      expect(skipped.status).toBe("failure");
      expect(skipped.sinks[0]).toMatchObject({ success: false, buffered: 1 });
      expect(skipped.sinks[0].error).toContain("circuit breaker open");
      expect(manager.getPendingOutbox()).toEqual({ rp: 4 });
      expect(await manager.reconnectUnhealthySinks()).toEqual([]);

      backend.up = true;
      expect(await manager.reconnectUnhealthySinks()).toEqual(["rp"]);
      const connected = backend.instances.at(-1);
      expect(connected?.connect).toHaveBeenCalledWith({ topic: "t" });
      expect(connected?.publishUpdates).toHaveBeenCalledTimes(4);
      expect(manager.getPendingOutbox()).toEqual({});
      expect((await manager.publishToSinks(updates)).status).toBe("success");
    });

    it("does not bring back a sink the user removed", async () => {
      const backend = registerFlaky();
      await manager.startSink("rp", {});
      await manager.removeSink("rp");
      backend.up = true;
      const created = backend.instances.length;

      expect(await manager.reconnectUnhealthySinks()).toEqual([]);
      expect(backend.instances).toHaveLength(created);
      expect(manager.getConfig().activeSinks).toEqual([]);
      expect((await manager.getStatus()).sinks).toEqual([]);
    });

    it("does not bring back a sink removed while the sweep was connecting it", async () => {
      let connect = () => {};
      let attempts = 0;
      const late = createMockSink({
        type: "rp",
        connect: vi.fn(() => new Promise<void>((resolve) => (connect = resolve))),
      });
      manager.registerSink("rp", () =>
        attempts++ === 0
          ? createMockSink({ connect: vi.fn().mockRejectedValue(new Error("down")) })
          : late
      );
      await manager.startSink("rp", {});

      const sweep = manager.reconnectUnhealthySinks();
      await vi.waitFor(() => expect(late.connect).toHaveBeenCalled());
      await manager.removeSink("rp");
      connect();

      expect(await sweep).toEqual([]);
      expect(late.disconnect).toHaveBeenCalled();
      expect(manager.getConfig().activeSinks).toEqual([]);
    });

    it("lets the user replace it, and connects normally when the backend is up", async () => {
      const backend = registerFlaky();
      await manager.startSink("rp", { topic: "old" });
      backend.up = true;
      await manager.addSink("rp", { topic: "new" });
      expect((await manager.getStatus()).sinks).toEqual([{ type: "rp", healthy: true }]);
      expect(manager.getConfig().sinkConfig.rp).toEqual({ topic: "new" });

      await manager.removeSink("rp");
      expect(await manager.startSink("rp", {})).toBeNull();
      expect((await manager.getStatus()).sinks[0].healthy).toBe(true);
    });

    it("still rejects an unknown sink type", async () => {
      await expect(manager.startSink("nope", {})).rejects.toThrow("Unknown sink type: nope");
      expect(manager.getConfig().activeSinks).toEqual([]);
    });

    it("fails a read from a source that did not start instead of returning no vehicles", async () => {
      manager.registerSource("db", () =>
        createMockSource({ type: "db", connect: vi.fn().mockRejectedValue(new Error("bad query")) })
      );
      expect((await manager.startSource("db", { query: "x" }))?.message).toBe("bad query");

      await expect(manager.getVehicles()).rejects.toThrow("not connected: bad query");
      await expect(manager.getFleets()).rejects.toThrow("not connected: bad query");
      expect((await manager.getStatus()).source).toEqual({
        type: "db",
        healthy: false,
        message: "not connected: bad query",
      });
      expect(manager.getConfig()).toMatchObject({
        activeSource: "db",
        sourceConfig: { db: { query: "x" } },
      });
    });
  });

  describe("a source that is down at startup", () => {
    /** A source type whose backend is down until `up` is set. */
    function registerFlakySource() {
      const backend = { up: false, error: "db down", instances: [] as DataSource[] };
      manager.registerSource("db", () => {
        const source = createMockSource({
          type: "db",
          connect: vi.fn(async () => {
            if (!backend.up) throw new Error(backend.error);
          }),
        });
        backend.instances.push(source);
        return source;
      });
      return backend;
    }

    it("is retried with its config until it connects, then left alone", async () => {
      const backend = registerFlakySource();
      await manager.startSource("db", { password: "db-secret" });
      backend.error = "still down";
      expect(await manager.reconnectSource()).toBe(false);
      expect((await manager.getStatus()).source).toEqual({
        type: "db",
        healthy: false,
        message: "not connected: still down",
      });

      backend.up = true;
      expect(await manager.reconnectSource()).toBe(true);
      expect(backend.instances.at(-1)?.connect).toHaveBeenCalledWith({ password: "db-secret" });
      expect((await manager.getStatus()).source).toEqual({ type: "db", healthy: true });
      expect(await manager.getVehicles()).toHaveLength(1);

      const created = backend.instances.length;
      expect(await manager.reconnectSource()).toBe(false);
      expect(backend.instances).toHaveLength(created);
    });

    it("is retried by the periodic loop, along with the sinks", async () => {
      vi.useFakeTimers();
      try {
        const backend = registerFlakySource();
        await manager.startSource("db", {});
        manager.startSinkReconnectLoop(1_000);
        backend.up = true;
        await vi.advanceTimersByTimeAsync(1_000);
        expect((await manager.getStatus()).source?.healthy).toBe(true);
      } finally {
        await manager.shutdown();
        vi.useRealTimers();
      }
    });

    it("does not replace a source the user set while it was connecting", async () => {
      let connect = () => {};
      let attempts = 0;
      const late = createMockSource({
        type: "db",
        connect: vi.fn(() => new Promise<void>((resolve) => (connect = resolve))),
      });
      manager.registerSource("db", () =>
        attempts++ === 0
          ? createMockSource({ connect: vi.fn().mockRejectedValue(new Error("down")) })
          : late
      );
      manager.registerSource("other", () => createMockSource({ type: "other" }));
      await manager.startSource("db", {});

      const attempt = manager.reconnectSource();
      await vi.waitFor(() => expect(late.connect).toHaveBeenCalled());
      expect(await manager.reconnectSource()).toBe(false); // no overlapping attempt
      await manager.setSource("other", {});
      connect();

      expect(await attempt).toBe(false);
      expect(late.disconnect).toHaveBeenCalled();
      expect(manager.getConfig().activeSource).toBe("other");
    });
  });

  describe("runtime sink reconnect", () => {
    it("leaves a healthy sink alone (no reconnect)", async () => {
      let created = 0;
      const factory = () => {
        created++;
        return createMockSink({
          type: "rp",
          healthCheck: vi.fn().mockResolvedValue({ healthy: true }),
        });
      };
      manager.registerSink("rp", factory);
      await manager.addSink("rp", { brokers: "x" });
      expect(created).toBe(1);

      const reconnected = await manager.reconnectUnhealthySinks();
      expect(reconnected).toEqual([]);
      // No new instance created: the healthy sink was not re-added.
      expect(created).toBe(1);
    });

    it("reconnects an unhealthy sink using its stored config", async () => {
      let created = 0;
      const sinks: DataSink[] = [];
      const factory = () => {
        created++;
        // First instance becomes unhealthy; the reconnected instance is healthy.
        const healthy = created > 1;
        const sink = createMockSink({
          type: "rp",
          healthCheck: vi.fn().mockResolvedValue({ healthy }),
        });
        sinks.push(sink);
        return sink;
      };
      manager.registerSink("rp", factory);
      await manager.addSink("rp", { brokers: "broker:9092" });

      const reconnected = await manager.reconnectUnhealthySinks();

      expect(reconnected).toEqual(["rp"]);
      // A fresh instance was connected with the stored config.
      expect(created).toBe(2);
      expect(sinks[1].connect).toHaveBeenCalledWith({ brokers: "broker:9092" });
      // The old, unhealthy instance was disconnected during the swap.
      expect(sinks[0].disconnect).toHaveBeenCalled();
    });

    it("keeps the broken sink in place when reconnect fails", async () => {
      let created = 0;
      const factory = () => {
        created++;
        const sink = createMockSink({
          type: "rp",
          healthCheck: vi.fn().mockResolvedValue({ healthy: false }),
        });
        // The reconnect instance fails to connect (backend still down).
        if (created > 1) {
          sink.connect = vi.fn().mockRejectedValue(new Error("still down"));
        }
        return sink;
      };
      manager.registerSink("rp", factory);
      await manager.addSink("rp", { brokers: "broker:9092" });

      const reconnected = await manager.reconnectUnhealthySinks();
      expect(reconnected).toEqual([]);
      // Sink remains registered (broken, awaiting the next sweep).
      const status = await manager.getStatus();
      expect(status.sinks.find((s) => s.type === "rp")).toBeDefined();
    });

    it("treats a throwing health check as unhealthy and attempts reconnect", async () => {
      let created = 0;
      const factory = () => {
        created++;
        return createMockSink({
          type: "rp",
          healthCheck:
            created === 1
              ? vi.fn().mockRejectedValue(new Error("probe blew up"))
              : vi.fn().mockResolvedValue({ healthy: true }),
        });
      };
      manager.registerSink("rp", factory);
      await manager.addSink("rp", {});

      const reconnected = await manager.reconnectUnhealthySinks();
      expect(reconnected).toEqual(["rp"]);
      expect(created).toBe(2);
    });

    it("redelivers outbox-buffered updates through the sweep once the sink reconnects", async () => {
      manager.setDeliveryOptions({ outbox: { enabled: true } });

      let created = 0;
      const instances: DataSink[] = [];
      manager.registerSink("rp", () => {
        created++;
        const broken = created === 1;
        const sink = createMockSink({
          type: "rp",
          publishUpdates: broken
            ? vi.fn().mockRejectedValue(new Error("broker down"))
            : vi.fn().mockResolvedValue(undefined),
          healthCheck: vi.fn().mockResolvedValue({ healthy: !broken }),
        });
        instances.push(sink);
        return sink;
      });
      await manager.addSink("rp", { brokers: "b:9092" });

      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      const result = await manager.publishUpdates(updates);
      assertPublishResult(result);
      expect(result.status).toBe("failure");
      // The failed batch is buffered rather than dropped.
      expect(manager.getPendingOutbox()).toEqual({ rp: 1 });

      // The sweep reconnects the sink and drains its outbox into the fresh instance.
      const reconnected = await manager.reconnectUnhealthySinks();

      expect(reconnected).toEqual(["rp"]);
      expect(instances[1].publishUpdates).toHaveBeenCalledWith(updates);
      expect(manager.getPendingOutbox()).toEqual({});
    });

    it("keeps updates buffered when the sink is still down at the next sweep", async () => {
      manager.setDeliveryOptions({ outbox: { enabled: true } });
      manager.registerSink("rp", () =>
        createMockSink({
          type: "rp",
          publishUpdates: vi.fn().mockRejectedValue(new Error("broker down")),
          healthCheck: vi.fn().mockResolvedValue({ healthy: false }),
        })
      );
      await manager.addSink("rp", {});

      await manager.publishUpdates([{ id: "v1", latitude: -1.28, longitude: 36.8 }]);
      await manager.reconnectUnhealthySinks();

      // Reconnect "succeeded" (a fresh broken instance), the flush did not:
      // the batch survives for the next sweep instead of being lost.
      expect(manager.getPendingOutbox()).toEqual({ rp: 1 });
    });

    it("buffers nothing and replays nothing with the outbox off (default)", async () => {
      let created = 0;
      const instances: DataSink[] = [];
      manager.registerSink("rp", () => {
        created++;
        const broken = created === 1;
        const sink = createMockSink({
          type: "rp",
          publishUpdates: broken
            ? vi.fn().mockRejectedValue(new Error("broker down"))
            : vi.fn().mockResolvedValue(undefined),
          healthCheck: vi.fn().mockResolvedValue({ healthy: !broken }),
        });
        instances.push(sink);
        return sink;
      });
      await manager.addSink("rp", {});

      await manager.publishUpdates([{ id: "v1", latitude: -1.28, longitude: 36.8 }]);
      await manager.reconnectUnhealthySinks();

      expect(manager.getPendingOutbox()).toEqual({});
      // At-most-once: the reconnected instance gets nothing replayed to it.
      expect(instances[1].publishUpdates).not.toHaveBeenCalled();
    });

    it("closes an open circuit breaker when the sweep finds the sink healthy", async () => {
      manager.setDeliveryOptions({ breaker: { failureThreshold: 2, cooldownMs: 60_000 } });

      // One long-lived sink whose publishes fail until `broken` is flipped, and
      // whose health check tracks the same flag — so the sweep sees it healthy
      // without replacing the instance.
      let broken = true;
      const publishUpdates = vi.fn(async () => {
        if (broken) throw new Error("broker down");
      });
      const sink = createMockSink({
        type: "rp",
        publishUpdates,
        healthCheck: vi.fn(async () => ({ healthy: !broken })),
      });
      manager.registerSink("rp", () => sink);
      await manager.addSink("rp", {});

      const updates: VehicleUpdate[] = [{ id: "v1", latitude: -1.28, longitude: 36.8 }];
      await manager.publishUpdates(updates);
      await manager.publishUpdates(updates);
      expect(publishUpdates).toHaveBeenCalledTimes(2);

      // Breaker is open: this publish never reaches the sink.
      const skipped = await manager.publishUpdates(updates);
      assertPublishResult(skipped);
      expect(publishUpdates).toHaveBeenCalledTimes(2);
      expect(skipped.sinks[0].error).toContain("circuit breaker open");

      // The backend comes back; the existing reconnect sweep closes the breaker
      // (no need to wait out the 60s cooldown).
      broken = false;
      await manager.reconnectUnhealthySinks();

      const resumed = await manager.publishUpdates(updates);
      assertPublishResult(resumed);
      expect(resumed.status).toBe("success");
      expect(publishUpdates).toHaveBeenCalledTimes(3);
    });

    it("start/stop loop is idempotent and stops on shutdown", async () => {
      manager.startSinkReconnectLoop(60_000);
      // Second call is a no-op (no throw, no duplicate timer leak).
      manager.startSinkReconnectLoop(60_000);
      manager.stopSinkReconnectLoop();
      // Stopping again is safe.
      manager.stopSinkReconnectLoop();
      await manager.shutdown();
    });
  });
});
