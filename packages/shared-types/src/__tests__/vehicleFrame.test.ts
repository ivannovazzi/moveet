import { describe, expect, it } from "vitest";
import type { VehicleDTO } from "../index";
import {
  decodeVehicleFrame,
  encodeVehicleFrame,
  VEHICLE_FRAME_HEADER_BYTES,
  VEHICLE_FRAME_RECORD_BYTES,
  VehicleFrameReader,
  type VehicleDefinition,
} from "../vehicleFrame";

function vehicle(id: string, overrides: Partial<VehicleDTO> = {}): VehicleDTO {
  return {
    id,
    name: `Vehicle ${id}`,
    type: "car",
    position: [-1.2863891, 36.8172239],
    speed: 42.42,
    heading: 271.5,
    ...overrides,
  };
}

function define(v: VehicleDTO, handle: number): VehicleDefinition {
  return { handle, id: v.id, name: v.name, type: v.type, fleetId: v.fleetId };
}

/** Encode with every vehicle defined, which is what a new client receives. */
function encodeAll(vehicles: VehicleDTO[], epoch = 7): Uint8Array {
  return encodeVehicleFrame(
    epoch,
    vehicles,
    vehicles.map((_, i) => i),
    vehicles.map(define)
  );
}

describe("vehicle frame codec", () => {
  it("round-trips every VehicleDTO field through a reader", () => {
    const vehicles = [
      vehicle("a", { fleetId: "fleet-1", etaSeconds: 93.5 }),
      vehicle("b", { type: "bus", position: [51.5, -0.1278], speed: 0, heading: 0 }),
      vehicle("ünit-ß", {
        timestamp: 1_790_000_000_123,
        faults: { active: ["clock_skew"], battery: 42.5, skewMs: -1200 },
      }),
    ];

    const decoded = new VehicleFrameReader().read(encodeAll(vehicles));

    expect(decoded).toHaveLength(3);
    decoded?.forEach((actual, i) => {
      const { position, ...rest } = vehicles[i];
      expect(actual).toEqual({ ...rest, position: expect.anything() });
      expect(actual.position[0]).toBeCloseTo(position[0], 7);
      expect(actual.position[1]).toBeCloseTo(position[1], 7);
    });
  });

  it("carries how the vehicles got there, in whole numbers", () => {
    const frame = decodeVehicleFrame(
      encodeVehicleFrame(1, [vehicle("a"), vehicle("b"), vehicle("c")], [4, 5, 6], [], {
        times: { at: 1_790_000_000_500, from: 1_790_000_000_000 },
        paths: [undefined, [[-1.2863881, 36.8172259]], []],
        jumps: [2],
        gone: [9],
        outside: 1,
      })
    );
    expect(frame).toMatchObject({
      times: { at: 1_790_000_000_500, from: 1_790_000_000_000 },
      paths: [1, 1, 1, 2],
      jumps: [2],
      gone: [9],
      outside: 1,
    });
  });

  it("carries where on the road vehicles are, to a few centimetres", () => {
    const vehicles = [
      vehicle("a", { laneOffset: [2.3, -7.1, 0] }),
      vehicle("b"),
      vehicle("c", { laneOffset: [-15.9, 0, -178.4] }),
      // Outside the area the client looks at, where nobody sees the lane.
      vehicle("d", { laneOffset: [1, 1, 1] }),
    ];
    const definitions = vehicles.map(define);
    const frame = encodeVehicleFrame(1, vehicles, [0, 1, 2, 3], definitions, { outside: 1 });
    const read = new VehicleFrameReader().read(frame);
    const [a, b, c, d] = (read ?? []).map((v) => v.laneOffset);
    expect(b).toBeUndefined();
    expect(d).toBeUndefined();
    for (const [actual, expected] of [
      [a, vehicles[0].laneOffset],
      [c, vehicles[2].laneOffset],
    ]) {
      expect(Math.abs(actual![0] - expected![0])).toBeLessThan(0.08);
      expect(Math.abs(actual![1] - expected![1])).toBeLessThan(0.08);
      expect(Math.abs(actual![2] - expected![2])).toBeLessThan(0.8);
    }
    const bare = encodeVehicleFrame(1, [vehicle("b")], [1], []);
    expect(decodeVehicleFrame(bare)?.lanes).toBeUndefined();
  });

  it("carries altitudes only where there is news, and readers keep the others", () => {
    const vehicles = [vehicle("a"), vehicle("b"), vehicle("c")];
    const definitions = vehicles.map(define);
    const frame = (altitudes: (number | null | undefined)[], defined = [] as typeof definitions) =>
      encodeVehicleFrame(1, vehicles, [0, 1, 2], defined, { altitudes });
    expect(decodeVehicleFrame(frame([undefined, 371, null]))?.altitudes).toEqual([1, 371, 2, null]);

    const reader = new VehicleFrameReader();
    const read = (bytes: Uint8Array) => reader.read(bytes)?.map((v) => v.altitude);
    expect(read(frame([250, 371, undefined], definitions))).toEqual([250, 371, undefined]);
    expect(read(frame([undefined, 372, undefined]))).toEqual([250, 372, undefined]);
    expect(read(frame([null, undefined, 0]))).toEqual([undefined, 372, 0]);
    // Handles mean other vehicles in a new epoch.
    expect(read(encodeVehicleFrame(2, vehicles, [0, 1, 2], definitions))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("carries why vehicles stand still", () => {
    const vehicles = [
      vehicle("a", { standing: "no_route" }),
      vehicle("b"),
      vehicle("c", { standing: "signal" }),
    ];
    const read = new VehicleFrameReader().read(encodeAll(vehicles)) ?? [];
    expect(read.map((v) => v.standing)).toEqual(["no_route", undefined, "signal"]);
  });

  it("says nothing of how they got there when that is not known", () => {
    const frame = decodeVehicleFrame(encodeAll([vehicle("a")]));
    expect(frame).toMatchObject({ times: undefined, paths: [], jumps: [], gone: [] });
  });

  it("omits the optional fields a vehicle does not carry", () => {
    const [decoded] = new VehicleFrameReader().read(encodeAll([vehicle("a")])) ?? [];
    expect(Object.keys(decoded).sort()).toEqual([
      "heading",
      "id",
      "name",
      "position",
      "speed",
      "type",
    ]);
  });

  it("holds position to a centimetre anywhere on the globe", () => {
    const corners: [number, number][] = [
      [90, 180],
      [-90, -180],
      [-33.8567844, 151.2152967],
    ];
    const frame = decodeVehicleFrame(
      encodeAll(corners.map((position, i) => vehicle(`v${i}`, { position })))
    );
    corners.forEach(([lat, lng], i) => {
      expect((frame?.lat[i] ?? 0) / 1e7).toBeCloseTo(lat, 7);
      expect((frame?.lng[i] ?? 0) / 1e7).toBeCloseTo(lng, 7);
    });
  });

  it("wraps headings into [0, 360) and clamps speeds to what the field holds", () => {
    const decoded = new VehicleFrameReader().read(
      encodeAll([
        vehicle("a", { heading: -90, speed: -3 }),
        vehicle("b", { heading: 360, speed: 5000 }),
        vehicle("c", { heading: 359.999 }),
      ])
    );
    expect(decoded?.map((v) => v.heading)).toEqual([270, 0, 0]);
    expect(decoded?.slice(0, 2).map((v) => v.speed)).toEqual([0, 655.35]);
  });

  it("costs 20 bytes a vehicle once the roster is known", () => {
    const vehicles = Array.from({ length: 50 }, (_, i) => vehicle(`v${i}`));
    const frame = encodeVehicleFrame(
      1,
      vehicles,
      vehicles.map((_, i) => i),
      []
    );
    expect(VEHICLE_FRAME_RECORD_BYTES).toBe(20);
    expect(frame.byteLength).toBe(VEHICLE_FRAME_HEADER_BYTES + 50 * VEHICLE_FRAME_RECORD_BYTES);
  });

  it("drops vehicles whose numbers are not finite and keeps the rest aligned", () => {
    const vehicles = [
      vehicle("a", { position: [Number.NaN, 36] }),
      vehicle("b", { speed: 10 }),
      vehicle("c", { heading: Number.POSITIVE_INFINITY }),
      vehicle("d", { speed: 20, timestamp: 5 }),
    ];
    const decoded = new VehicleFrameReader().read(encodeAll(vehicles));
    expect(decoded?.map((v) => [v.id, v.speed, v.timestamp])).toEqual([
      ["b", 10, undefined],
      ["d", 20, 5],
    ]);
  });

  it("remembers definitions between frames and takes updated ones", () => {
    const reader = new VehicleFrameReader();
    const v = vehicle("a");
    reader.read(encodeVehicleFrame(1, [v], [3], [define(v, 3)]));
    expect(reader.read(encodeVehicleFrame(1, [v], [3], []))?.[0].name).toBe("Vehicle a");

    const renamed = { ...v, name: "Renamed", fleetId: "f1" };
    reader.read(encodeVehicleFrame(1, [renamed], [3], [define(renamed, 3)]));
    expect(reader.read(encodeVehicleFrame(1, [renamed], [3], []))?.[0]).toMatchObject({
      name: "Renamed",
      fleetId: "f1",
    });
  });

  it("forgets its roster when the epoch changes, so a reused handle cannot be misread", () => {
    const reader = new VehicleFrameReader();
    const v = vehicle("a");
    reader.read(encodeVehicleFrame(1, [v], [0], [define(v, 0)]));
    expect(reader.read(encodeVehicleFrame(2, [v], [0], []))).toEqual([]);
  });

  it("reads a frame that starts at an unaligned offset of a larger buffer", () => {
    const frame = encodeAll([vehicle("a"), vehicle("b")]);
    const padded = new Uint8Array(frame.byteLength + 3);
    padded.set(frame, 3);
    expect(new VehicleFrameReader().read(padded.subarray(3))?.map((v) => v.id)).toEqual(["a", "b"]);
  });

  it("rejects anything that is not a complete frame", () => {
    const frame = encodeAll([vehicle("a")]);
    const wrongMagic = frame.slice();
    wrongMagic[0] ^= 0xff;
    const brokenTail = frame.slice();
    brokenTail[brokenTail.length - 1] = 0;
    for (const bad of [
      new Uint8Array(0),
      new Uint8Array(8),
      frame.slice(0, frame.length - 1),
      wrongMagic,
      brokenTail,
    ]) {
      expect(decodeVehicleFrame(bad)).toBeNull();
      expect(new VehicleFrameReader().read(bad)).toBeNull();
    }
  });
});
