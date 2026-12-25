import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocket, WebSocketServer } from "ws";
import {
  BINARY_VEHICLES_PROTOCOL,
  decodeVehicleFrame,
  type SubscribeFilter,
  type VehicleFrame,
} from "@moveet/shared-types";
import { WS_BROADCASTER } from "../constants";
import { ClientFanout } from "../modules/ws/ClientFanout";
import type { VehicleStep } from "../modules/ws/vehicleStep";
import type { VehicleDTO } from "../types";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const M = 1 / 111_320;
const south: SubscribeFilter = { bbox: { minLat: -2, maxLat: 0, minLng: 0, maxLng: 1 } };
const north: SubscribeFilter = { bbox: { minLat: 0, maxLat: 2, minLng: 0, maxLng: 1 } };

class Client {
  readonly protocol = BINARY_VEHICLES_PROTOCOL;
  readyState = 1;
  bufferedAmount = 0;
  readonly close = vi.fn();
  readonly on = vi.fn();
  readonly frames: VehicleFrame[] = [];
  private readonly names = new Map<number, string>();

  send(payload: Uint8Array): void {
    const frame = decodeVehicleFrame(payload);
    if (!frame) throw new Error("not a frame");
    for (const { handle, id } of frame.definitions) this.names.set(handle, id);
    this.frames.push(frame);
  }

  /** What the last frame said, by the names the client has for the handles. */
  get last() {
    const frame = this.frames[this.frames.length - 1];
    const ids = Array.from(frame.handles, (handle) => this.names.get(handle));
    return {
      ids,
      jumps: frame.jumps.map((i) => ids[i]),
      gone: frame.gone.map((handle) => this.names.get(handle)),
      times: frame.times,
      paths: frame.paths,
    };
  }
}

const vehicle = (id: string, lat: number, speed = 40): VehicleDTO => ({
  id,
  name: id,
  type: "car",
  position: [lat, 0.5],
  speed,
  heading: 0,
});

let clients: Set<Client>;
let fanout: ClientFanout;
let time: number;

function connect(filter?: SubscribeFilter): Client {
  const client = new Client();
  clients.add(client);
  if (filter) look(client, filter);
  return client;
}

function look(client: Client, filter: SubscribeFilter | null): void {
  fanout.setClientFilter(client as unknown as WebSocket, filter);
}

function tick(vehicles: VehicleDTO[], paths: VehicleStep["paths"] = new Map()): void {
  for (const v of vehicles) fanout.indexVehicle(v.id, v.position[0], v.position[1]);
  fanout.fanoutVehicles(vehicles, { at: time + 500, from: time, simMs: 500, paths });
  time += 500;
}

beforeEach(() => {
  clients = new Set();
  time = 10_000;
  fanout = new ClientFanout({ clients } as unknown as WebSocketServer, {
    pingIntervalMs: 0,
    pongTimeoutMs: 0,
  });
});

describe("what a frame says about time", () => {
  it("is when the vehicles were there and when they set off", () => {
    const client = connect();
    tick([vehicle("a", -1)]);
    tick([vehicle("a", -1 + 5 * M)]);
    expect(client.last.times).toEqual({ at: 11_000, from: 10_500 });
  });

  it("goes back to the last frame a slow client took", () => {
    const client = connect();
    tick([vehicle("a", -1)]);
    client.bufferedAmount = WS_BROADCASTER.BACKPRESSURE_THRESHOLD + 1;
    tick([vehicle("a", -1 + 5 * M)]);
    client.bufferedAmount = 0;
    tick([vehicle("a", -1 + 10 * M)]);
    expect(client.last.times).toEqual({ at: 11_500, from: 10_500 });
    expect(client.last.jumps).toEqual([]);
  });

  it("starts at the last step for a vehicle that stood still in between", () => {
    const client = connect();
    tick([vehicle("a", -1, 0)]);
    for (let i = 0; i < 5; i++) tick([vehicle("a", -1, 0)]);
    expect(client.frames).toHaveLength(1);
    tick([vehicle("a", -1 + 2 * M)]);
    expect(client.last.times).toEqual({ at: 13_500, from: 13_000 });
  });
});

describe("where on the road a vehicle is", () => {
  it("is told of a vehicle that pulls over without driving on", () => {
    const client = connect();
    const at = (east: number): VehicleDTO => ({ ...vehicle("a", -1, 0), laneOffset: [east, 0, 0] });
    tick([at(2)]);
    tick([at(2.05)]);
    expect(client.frames).toHaveLength(1);
    tick([at(2.3)]);
    expect(client.frames).toHaveLength(2);
    expect(client.last.jumps).toEqual([]);
  });
});

describe("why a vehicle stands still", () => {
  it("is sent when it changes, although the vehicle does not move", () => {
    const client = connect();
    const at = (standing: VehicleDTO["standing"]): VehicleDTO => ({
      ...vehicle("a", -1, 0),
      standing,
    });
    tick([at("signal")]);
    tick([at("signal")]);
    expect(client.frames).toHaveLength(1);
    tick([at("queue")]);
    expect(client.frames).toHaveLength(2);
    tick([at(undefined)]);
    expect(client.frames).toHaveLength(3);
  });
});

describe("a device that goes silent", () => {
  const silent = (v: VehicleDTO): VehicleDTO => ({ ...v, faults: { active: ["signal_loss"] } });

  it("is sent although the vehicle stands where it stood, once each way", () => {
    const client = connect();
    const parked = vehicle("a", -1, 0);
    tick([parked]);
    tick([silent(parked)]);
    expect(client.frames).toHaveLength(2);
    expect(client.frames[1].samples[0].faults?.active).toEqual(["signal_loss"]);
    tick([silent(parked)]);
    expect(client.frames).toHaveLength(2);
    tick([parked]);
    expect(client.frames).toHaveLength(3);
    expect(client.frames[2].samples).toEqual([]);
  });
});

describe("how a vehicle got there", () => {
  it("is told by the corners it went around, and shared between clients", () => {
    const [a, b] = [connect(), connect()];
    tick([vehicle("a", -1), vehicle("b", -1)]);
    tick(
      [vehicle("a", -1 + 5 * M), vehicle("b", -1 + 5 * M)],
      new Map([["b", [[-1 + 5 * M, 0.5 - 1e-4]]]])
    );
    expect(a.last.paths).toEqual([1, 1, 0, -100]);
    expect(b.frames[1]).toEqual(a.frames[1]);
  });

  it("is a jump when it cannot have driven that far", () => {
    const client = connect();
    tick([vehicle("a", -1), vehicle("b", -1)]);
    tick([vehicle("a", -1 + 20 * M), vehicle("b", -1.2)]);
    expect(client.last.jumps).toEqual(["b"]);
  });

  it("is told down to a crawl, and when it comes to a stop", () => {
    const client = connect();
    tick([vehicle("a", -1, 2)]);
    tick([vehicle("a", -1 + 0.3 * M, 2)]);
    expect(client.frames).toHaveLength(2);
    tick([vehicle("a", -1 + 0.3 * M, 0)]);
    expect(client.frames).toHaveLength(3);
  });
});

describe("a client that looks at part of the map", () => {
  it("is told once which vehicles it will not hear of", () => {
    const client = connect(south);
    tick([vehicle("in", -1), vehicle("out", 1)]);
    expect(client.last).toMatchObject({ ids: ["in"], gone: ["out"] });
    tick([vehicle("in", -1 + 5 * M), vehicle("out", 1 + 5 * M)]);
    expect(client.last).toMatchObject({ ids: ["in"], gone: [] });
  });

  it("is told when a vehicle leaves it, and where it comes back", () => {
    const client = connect(south);
    tick([vehicle("a", -5 * M)]);
    tick([vehicle("a", 5 * M)]);
    expect(client.last).toMatchObject({ ids: [], gone: ["a"] });
    tick([vehicle("a", -5 * M)]);
    expect(client.last).toMatchObject({ ids: ["a"], jumps: ["a"], gone: [] });
  });

  it("is told at once what is in the part it turns to", () => {
    const client = connect(south);
    const fleet = (metres: number) => [
      vehicle("a", -1 + metres * M),
      vehicle("b", 1 + metres * M),
      vehicle("parked", 1, 0),
    ];
    tick(fleet(0));
    tick(fleet(5));
    look(client, north);

    // Where they were before the last step, and then the step itself.
    const [start, step] = client.frames.slice(-2);
    expect(start).toMatchObject({ count: 2, jumps: [0, 1], times: { at: 10_500, from: 10_500 } });
    expect(start.lat[0]).toBe(1e7);
    expect(client.last).toMatchObject({ ids: ["b"], gone: ["a"], jumps: [] });
    expect(step.times).toEqual({ at: 11_000, from: 10_500 });
    const told = client.frames.length;
    look(client, structuredClone(north));
    expect(client.frames).toHaveLength(told);
  });
});

describe("a client that also wants the vehicles outside its area", () => {
  const wide: SubscribeFilter = { ...south, outside: true };
  const outsideOf = (client: Client, frame = client.frames.length - 1) =>
    client.frames[frame].outside;

  it("hears of each of them every few steps, after those inside", () => {
    const client = connect(wide);
    const fleet = (metres: number) => [
      vehicle("in", -1 + metres * M),
      ...Array.from({ length: 8 }, (_, i) => vehicle(`out${i}`, 1 + metres * M)),
    ];
    tick(fleet(0));
    expect(outsideOf(client)).toBe(8);
    const heard: string[] = [];
    for (let i = 1; i <= WS_BROADCASTER.OUTSIDE_TURNS; i++) {
      tick(fleet(i * 5));
      expect(client.last.ids[0]).toBe("in");
      expect(outsideOf(client)).toBe(2);
      heard.push(...(client.last.ids.slice(1) as string[]));
    }
    expect(heard.sort()).toEqual(
      fleet(0)
        .slice(1)
        .map((v) => v.id)
    );
  });

  it("hears at once when one stops or sets off", () => {
    const client = connect(wide);
    for (let i = 0; i < 4; i++) {
      tick([vehicle("out", 1 + i * M)]);
      tick([vehicle("out", 1 + i * M, 0)]);
      expect(client.last.ids).toEqual(["out"]);
      expect(outsideOf(client)).toBe(1);
    }
  });

  it("hears every move of the vehicle it follows, as if that were inside", () => {
    const client = connect({ ...wide, follow: "out3" });
    const fleet = (metres: number) =>
      Array.from({ length: 8 }, (_, i) => vehicle(`out${i}`, 1 + metres * M));
    tick(fleet(0));
    for (let i = 1; i <= WS_BROADCASTER.OUTSIDE_TURNS; i++) {
      tick(fleet(i * 5));
      const { ids, jumps, gone } = client.last;
      expect(ids.slice(0, ids.length - outsideOf(client))).toEqual(["out3"]);
      expect({ jumps, gone }).toEqual({ jumps: [], gone: [] });
    }
    look(client, wide);
    tick(fleet(50));
    expect(client.frames.some((frame) => frame.gone.length === 1)).toBe(true);
  });

  it("does not hear of what it filters by fleet", () => {
    const client = connect({ ...wide, fleetIds: ["f1"] });
    tick([vehicle("in", -1), vehicle("out", 1)]);
    expect(client.last).toMatchObject({ ids: [], gone: ["in", "out"] });
  });
});

it("tells a new client about vehicles that are not moving any more", () => {
  tick([vehicle("parked", -1, 0), vehicle("a", -1)]);
  const client = connect();
  tick([vehicle("a", -1 + 5 * M)]);
  expect([...client.last.ids].sort()).toEqual(["a", "parked"]);
});
