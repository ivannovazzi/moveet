import type { AddressInfo } from "net";
import { EventEmitter } from "events";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BINARY_VEHICLES_PROTOCOL,
  decodeVehicleFrame,
  VehicleFrameReader,
} from "@moveet/shared-types";
import { encodeMessage, encodeVehicles } from "../modules/ws/wireEnvelope";
import { startGateway, type GatewayHandle } from "../ws-gateway";
import type { VehicleDTO } from "../types";

vi.mock("../utils/logger", () => {
  const log = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { default: log, createLogger: () => log };
});

vi.mock("../utils/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/config")>();
  return {
    ...actual,
    config: { ...actual.config, redisUrl: "redis://unused", wsGatewayPort: 0 },
  };
});

/** Stands in for the Redis connection; `bus.emit("message", ...)` publishes. */
const bus = new EventEmitter();
vi.mock("ioredis", () => ({
  default: class {
    on(event: string, listener: (...args: unknown[]) => void) {
      bus.on(event, listener);
    }
    async subscribe() {}
    async quit() {
      bus.removeAllListeners();
    }
  },
}));

function vehicle(id: string, lat: number): VehicleDTO {
  return {
    id,
    name: `Unit ${id}`,
    type: "car",
    position: [lat, 36.75],
    speed: 30,
    heading: 90,
  };
}

const publish = (envelope: string) => bus.emit("message", "channel", envelope);

describe("ws gateway vehicle frames", () => {
  let gateway: GatewayHandle;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    gateway = await startGateway();
  });

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate();
    await gateway.close();
  });

  async function connect(protocols: string[]) {
    const { port } = gateway.server.address() as AddressInfo;
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, protocols);
    sockets.push(socket);
    const frames: Array<{ data: Buffer; isBinary: boolean }> = [];
    socket.on("message", (data: Buffer, isBinary) => frames.push({ data, isBinary }));
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    return { socket, frames };
  }

  it("re-encodes vehicles off the bus for binary clients and forwards the rest as JSON", async () => {
    const binary = await connect([BINARY_VEHICLES_PROTOCOL]);
    const json = await connect([]);
    const vehicles = [vehicle("a", -1.25), vehicle("b", -1.5)];

    publish(encodeVehicles(vehicles));
    publish(encodeMessage("route:completed", { vehicleId: "a" }));
    await vi.waitFor(() => {
      expect(binary.frames).toHaveLength(2);
      expect(json.frames).toHaveLength(2);
    });

    expect(binary.frames.map((f) => f.isBinary)).toEqual([true, false]);
    expect(new VehicleFrameReader().read(binary.frames[0].data)).toEqual(vehicles);
    expect(json.frames.map((f) => f.isBinary)).toEqual([false, false]);
    expect(JSON.parse(json.frames[0].data.toString()).data).toEqual(vehicles);
  });

  it("applies a client's bbox filter to its binary frames", async () => {
    const { socket, frames } = await connect([BINARY_VEHICLES_PROTOCOL]);
    const bbox = { minLat: -1.3, maxLat: -1.2, minLng: 36, maxLng: 37 };
    socket.send(JSON.stringify({ type: "subscribe", filter: { bbox } }));
    // The reply to a ping proves the subscribe frame before it was handled.
    await new Promise<void>((resolve) => {
      socket.once("pong", () => resolve());
      socket.ping();
    });

    publish(encodeVehicles([vehicle("in", -1.25), vehicle("out", -1.5)]));
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    expect(new VehicleFrameReader().read(frames[0].data)?.map((v) => v.id)).toEqual(["in"]);
  });

  it("forwards signals only to clients that asked, binary ones included", async () => {
    const asking = await connect([BINARY_VEHICLES_PROTOCOL]);
    const silent = await connect([BINARY_VEHICLES_PROTOCOL]);
    asking.socket.send(JSON.stringify({ type: "subscribe", filter: { signals: true } }));
    await new Promise<void>((resolve) => {
      asking.socket.once("pong", () => resolve());
      asking.socket.ping();
    });

    publish(encodeMessage("signals", [["s1", "GR"]]));
    publish(encodeVehicles([vehicle("a", -1.25)]));
    await vi.waitFor(() => {
      expect(asking.frames).toHaveLength(2);
      expect(silent.frames).toHaveLength(1);
    });
    expect(JSON.parse(asking.frames[0].data.toString())).toEqual({
      type: "signals",
      data: [["s1", "GR"]],
    });
    expect(silent.frames[0].isBinary).toBe(true);
    expect(asking.frames[1].data.equals(silent.frames[0].data)).toBe(true);
  });

  it("forgets the old roster when the simulation resets", async () => {
    const { frames } = await connect([BINARY_VEHICLES_PROTOCOL]);
    publish(encodeVehicles([vehicle("a", -1.25), vehicle("b", -1.5)]));
    expect(gateway.fanout.indexedVehicleCount).toBe(2);
    publish(encodeMessage("reset", { vehicles: [], directions: [] }));
    expect(gateway.fanout.indexedVehicleCount).toBe(0);
    publish(encodeVehicles([vehicle("c", -1.25)]));

    await vi.waitFor(() => expect(frames).toHaveLength(3));
    const [first, , last] = frames.map((f) => (f.isBinary ? decodeVehicleFrame(f.data) : null));
    expect(last?.epoch).not.toBe(first?.epoch);
    expect(last?.definitions.map((d) => d.id)).toEqual(["c"]);
  });
});
