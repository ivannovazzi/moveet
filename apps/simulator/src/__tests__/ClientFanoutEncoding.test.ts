import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocket, WebSocketServer } from "ws";
import {
  BINARY_VEHICLES_PROTOCOL,
  decodeVehicleFrame,
  VehicleFrameReader,
} from "@moveet/shared-types";
import { ClientFanout } from "../modules/ws/ClientFanout";
import { selectSubprotocol } from "../modules/ws/subprotocol";
import { WS_BROADCASTER } from "../constants";
import type { SubscribeFilter, VehicleDTO } from "../types";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const CITY: SubscribeFilter = { bbox: { minLat: -2, maxLat: -1, minLng: 36, maxLng: 37 } };

class FakeClient {
  readyState = 1;
  bufferedAmount = 0;
  readonly send = vi.fn();
  readonly close = vi.fn();
  readonly on = vi.fn();
  private readonly reader = new VehicleFrameReader();

  constructor(readonly protocol = "") {}

  /** What this client understood from every frame it was sent, in order. */
  received(): VehicleDTO[][] {
    return this.send.mock.calls.map(([payload]) => {
      if (this.protocol === BINARY_VEHICLES_PROTOCOL) return this.reader.read(payload) ?? [];
      return JSON.parse(String(payload)).data;
    });
  }

  /** Ids per frame. */
  ids(): string[][] {
    return this.received().map((frame) => frame.map((v) => v.id));
  }
}

function vehicle(id: string, lat = -1.286, overrides: Partial<VehicleDTO> = {}): VehicleDTO {
  return {
    id,
    name: `Vehicle ${id}`,
    type: "car",
    position: [lat, 36.817],
    speed: 40,
    heading: 90,
    ...overrides,
  };
}

let clients: Set<FakeClient>;
let fanout: ClientFanout;

function connect(protocol = "", filter?: SubscribeFilter): FakeClient {
  const client = new FakeClient(protocol);
  clients.add(client);
  if (filter) fanout.setClientFilter(client as unknown as WebSocket, filter);
  return client;
}

function flush(...vehicles: VehicleDTO[]): void {
  for (const v of vehicles) fanout.indexVehicle(v.id, v.position[0], v.position[1]);
  fanout.fanoutVehicles(vehicles);
}

beforeEach(() => {
  clients = new Set();
  fanout = new ClientFanout({ clients } as unknown as WebSocketServer, {
    pingIntervalMs: 0,
    pongTimeoutMs: 0,
  });
});

describe("selectSubprotocol", () => {
  it("picks the binary protocol wherever the client lists it", () => {
    expect(selectSubprotocol(new Set(["other", BINARY_VEHICLES_PROTOCOL]))).toBe(
      BINARY_VEHICLES_PROTOCOL
    );
  });

  it("keeps the ws default, the first offer, for clients that ask for something else", () => {
    expect(selectSubprotocol(new Set(["other", "another"]))).toBe("other");
  });
});

describe("clients that differ only in the signals flag", () => {
  it.each([
    ["json", ""],
    ["binary", BINARY_VEHICLES_PROTOCOL],
  ])("share one %s vehicle payload", (_format, protocol) => {
    const unfiltered = [connect(protocol), connect(protocol, { signals: true })];
    const filtered = [connect(protocol, CITY), connect(protocol, { ...CITY, signals: true })];
    flush(vehicle("in", -1.5), vehicle("out", 5));

    const payload = (client: FakeClient) => client.send.mock.calls[0][0];
    // A payload for one client can be a string, which toBe compares by value.
    expect(payload(unfiltered[0])).toBeInstanceOf(Uint8Array);
    expect(payload(filtered[0])).toBeInstanceOf(Uint8Array);
    expect(payload(unfiltered[1])).toBe(payload(unfiltered[0]));
    expect(payload(filtered[1])).toBe(payload(filtered[0]));
    expect(unfiltered[1].ids()).toEqual([["in", "out"]]);
    expect(filtered[1].ids()).toEqual([["in"]]);
  });
});

describe("binary clients", () => {
  it("get frames while other clients on the same server keep getting JSON", () => {
    const binary = connect(BINARY_VEHICLES_PROTOCOL);
    const json = connect();
    flush(vehicle("a"), vehicle("b"));

    expect(binary.send.mock.calls[0][0]).toBeInstanceOf(Uint8Array);
    expect(JSON.parse(String(json.send.mock.calls[0][0])).type).toBe("vehicles");
    expect(binary.ids()).toEqual([["a", "b"]]);
    expect(json.ids()).toEqual([["a", "b"]]);
  });

  it("still get every other message as JSON text", () => {
    const binary = connect(BINARY_VEHICLES_PROTOCOL);
    fanout.broadcast("route:completed", { vehicleId: "a" });
    expect(binary.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "route:completed", data: { vehicleId: "a" } })
    );
  });

  it("are sent a definition once, and again only when it changes", () => {
    const binary = connect(BINARY_VEHICLES_PROTOCOL);
    flush(vehicle("a", -1.1));
    flush(vehicle("a", -1.2));
    flush(vehicle("a", -1.3, { fleetId: "f1" }));
    flush(vehicle("a", -1.4, { fleetId: "f1" }));

    const defined = binary.send.mock.calls.map(
      ([payload]) => decodeVehicleFrame(payload)?.definitions.length
    );
    expect(defined).toEqual([1, 0, 1, 0]);
    expect(binary.received().map(([v]) => v.fleetId)).toEqual([undefined, undefined, "f1", "f1"]);
  });

  it("are told an altitude in whole metres when it changes, and keep it in between", () => {
    const binary = connect(BINARY_VEHICLES_PROTOCOL);
    const json = connect();
    flush(vehicle("a", -1.1, { altitude: 250.2 }), vehicle("flat", -1.1));
    flush(vehicle("a", -1.2, { altitude: 250.4 }), vehicle("flat", -1.2));
    flush(vehicle("a", -1.3, { altitude: 251.7 }), vehicle("flat", -1.3));
    // As after a switch to a map without heights.
    flush(vehicle("a", -1.4), vehicle("flat", -1.4));

    const sent = binary.send.mock.calls.map(([payload]) => decodeVehicleFrame(payload)?.altitudes);
    expect(sent).toEqual([[0, 250], [], [0, 252], [0, null]]);
    expect(binary.received().map(([a]) => a.altitude)).toEqual([250, 250, 252, undefined]);
    expect(json.received().map(([a]) => a.altitude)).toEqual([250.2, 250.4, 251.7, undefined]);
  });

  it("are told the altitude on joining others that know it already", () => {
    const early = connect(BINARY_VEHICLES_PROTOCOL);
    flush(vehicle("a", -1.1, { altitude: 250 }));
    const late = connect(BINARY_VEHICLES_PROTOCOL);
    flush(vehicle("a", -1.2, { altitude: 250 }));
    flush(vehicle("a", -1.3, { altitude: 250 }));
    expect(early.received().at(-1)?.[0].altitude).toBe(250);
    expect(late.received().map(([a]) => a.altitude)).toEqual([250, 250]);
  });

  it("are delta-filtered like JSON clients", () => {
    const binary = connect(BINARY_VEHICLES_PROTOCOL);
    flush(vehicle("still"), vehicle("moving", -1.1));
    flush(vehicle("still"), vehicle("moving", -1.2));
    flush(vehicle("still"), vehicle("moving", -1.2));
    expect(binary.ids()).toEqual([["still", "moving"], ["moving"]]);
  });

  it("are filtered by bbox, fleet and type", () => {
    const vehicles = [
      vehicle("in", -1.5, { fleetId: "f1", type: "bus" }),
      vehicle("outside", 5, { fleetId: "f1", type: "bus" }),
      vehicle("other-fleet", -1.5, { fleetId: "f2", type: "bus" }),
      vehicle("other-type", -1.5, { fleetId: "f1" }),
    ];
    const bbox = connect(BINARY_VEHICLES_PROTOCOL, CITY);
    const all = connect(BINARY_VEHICLES_PROTOCOL, {
      ...CITY,
      fleetIds: ["f1"],
      vehicleTypes: ["bus"],
    });
    flush(...vehicles);
    expect(bbox.ids()).toEqual([["in", "other-fleet", "other-type"]]);
    expect(all.ids()).toEqual([["in"]]);
  });

  it("are given a new epoch and a full roster after a reset", () => {
    const binary = connect(BINARY_VEHICLES_PROTOCOL);
    flush(vehicle("a", -1.1), vehicle("b", -1.1));
    fanout.clearIndex();
    flush(vehicle("b", -1.2));

    const [before, after] = binary.send.mock.calls.map(([payload]) => decodeVehicleFrame(payload));
    expect(after?.epoch).not.toBe(before?.epoch);
    expect(after?.definitions.map((d) => d.id)).toEqual(["b"]);
    expect(binary.ids()).toEqual([["a", "b"], ["b"]]);
  });
});

describe.each([
  ["json", ""],
  ["binary", BINARY_VEHICLES_PROTOCOL],
])("clients with identical filters (%s)", (_name, protocol) => {
  it("are handed one encoding of the batch", () => {
    const [a, b] = [connect(protocol, CITY), connect(protocol, structuredClone(CITY))];
    flush(vehicle("x"), vehicle("far", 10));
    expect(a.ids()).toEqual([["x"]]);
    expect(b.send.mock.calls[0][0]).toBe(a.send.mock.calls[0][0]);
  });

  it("do not share with a client whose filter differs", () => {
    const a = connect(protocol, CITY);
    const b = connect(protocol);
    flush(vehicle("x"), vehicle("far", 10));
    expect(a.ids()).toEqual([["x"]]);
    expect(b.ids()).toEqual([["x", "far"]]);
  });

  it("catch a late joiner up without repeating the batch to the others", () => {
    const early = connect(protocol);
    flush(vehicle("a", -1.1), vehicle("b", -1.1));
    const late = connect(protocol);
    flush(vehicle("a", -1.2), vehicle("b", -1.1));
    expect(early.ids()).toEqual([["a", "b"], ["a"]]);
    expect(late.ids()).toEqual([["a", "b"]]);

    // From the next batch on, both are served from one encoding again.
    flush(vehicle("a", -1.3), vehicle("b", -1.1));
    expect(late.ids().at(-1)).toEqual(["a"]);
    expect(late.send.mock.lastCall?.[0]).toBe(early.send.mock.lastCall?.[0]);
  });

  it("converge even when a joiner was told a slightly different position", () => {
    const step = WS_BROADCASTER.POSITION_DELTA_THRESHOLD * 0.6;
    const early = connect(protocol);
    flush(vehicle("a", -1.1));
    const late = connect(protocol);
    flush(vehicle("a", -1.1 + step)); // below the threshold for early, new to late
    flush(vehicle("a", -1.1 + step), vehicle("b"));
    flush(vehicle("a", -1.1 + step), vehicle("b", -1.2));
    expect(late.send.mock.lastCall?.[0]).toBe(early.send.mock.lastCall?.[0]);
    // Nobody is left further from the truth than the threshold.
    for (const client of [early, late]) {
      const last = client
        .received()
        .flat()
        .findLast((v) => v.id === "a");
      expect(Math.abs((last?.position[0] ?? 0) - (-1.1 + step))).toBeLessThan(
        WS_BROADCASTER.POSITION_DELTA_THRESHOLD
      );
    }
  });

  it("do not lose updates one of them was too slow to take", () => {
    const fast = connect(protocol);
    const slow = connect(protocol);
    flush(vehicle("a", -1.1), vehicle("b", -1.1));
    slow.bufferedAmount = WS_BROADCASTER.BACKPRESSURE_THRESHOLD + 1;
    flush(vehicle("a", -1.2), vehicle("b", -1.1));
    slow.bufferedAmount = 0;
    flush(vehicle("a", -1.2), vehicle("b", -1.1));

    expect(slow.received().at(-1)).toEqual([
      expect.objectContaining({ id: "a", position: [-1.2, 36.817] }),
    ]);
    expect(fast.ids().slice(0, 2)).toEqual([["a", "b"], ["a"]]);
  });

  it("do not lose updates one of them failed to send", () => {
    const good = connect(protocol);
    const bad = connect(protocol);
    bad.send.mockImplementationOnce(() => {
      throw new Error("socket gone");
    });
    flush(vehicle("a"));
    bad.send.mockClear();
    flush(vehicle("a"));
    expect(bad.ids()).toEqual([["a"]]);
    expect(good.ids()[0]).toEqual(["a"]);
  });

  it("keep what they were sent when one of them moves its viewport", () => {
    const moving = connect(protocol, CITY);
    const staying = connect(protocol, CITY);
    flush(vehicle("a"), vehicle("north", 0));
    fanout.setClientFilter(moving as unknown as WebSocket, {
      bbox: { minLat: -2, maxLat: 1, minLng: 36, maxLng: 37 },
    });
    flush(vehicle("a"), vehicle("north", 0));
    expect(moving.ids()).toEqual([["a"], ["north"]]);
    expect(staying.ids()).toEqual([["a"]]);
  });
});

describe("json payloads", () => {
  it("are the same bytes whether encoded for one filter or for many", () => {
    const vehicles = [vehicle("a", -1.5, { fleetId: "f", etaSeconds: 3.25 }), vehicle("b", 5)];
    const lone = connect();
    flush(...vehicles);
    clients.clear();
    const [all, city] = [connect(), connect("", CITY)];
    flush(...vehicles);
    expect(String(all.send.mock.calls[0][0])).toBe(String(lone.send.mock.calls[0][0]));
    expect(String(city.send.mock.calls[0][0])).toBe(
      JSON.stringify({ type: "vehicles", data: [vehicles[0]] })
    );
  });

  it("go out as text frames even when several clients share the buffer", () => {
    const pair = [connect(), connect()];
    flush(vehicle("a"));
    for (const client of pair) {
      const [payload, options] = client.send.mock.calls[0];
      expect(typeof payload === "string" || options?.binary === false).toBe(true);
    }
  });
});
