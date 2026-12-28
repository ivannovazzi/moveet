// ─── Binary vehicle frames ──────────────────────────────────────────
// The compact encoding of a `vehicles` batch, for clients that negotiate
// BINARY_VEHICLES_PROTOCOL when they open the WebSocket. Everyone else keeps
// getting the JSON message. The layout is specified in
// apps/simulator/asyncapi.yaml (message `vehiclesBinary`).
//
// Little-endian, columns one after the other, n = number of vehicles:
//
//   u32 magic "MVV1"   u32 epoch   u32 n   u32 tail length in bytes
//   u32 handle[n]
//   i32 latitude[n]    1e-7 degrees (about 1 cm)
//   i32 longitude[n]   1e-7 degrees
//   f32 etaSeconds[n]  NaN when the vehicle has no route
//   u16 speed[n]       0.01 km/h
//   u16 heading[n]     0.01 degrees, 0 to 359.99
//   tail               UTF-8 JSON, VehicleFrameTail; empty when not needed
//
// What rarely changes (id, name, type, fleet) travels once per client, in the
// tail of the first frame that mentions the vehicle, and is referred to by
// handle afterwards. A handle is only meaningful within its epoch.
//
// The tail also says how the vehicles got where the columns put them: over what
// time, around which corners, and which of them were not followed on the way.
// And it says how far off the middle of the road, where every position is, they
// are to be drawn, why those that stand still do, and how high up they are.
// A client that ignores all of that still has every position.
//
// Columns rather than records: every column is naturally aligned, so a client
// reads the frame through typed-array views without copying or parsing it.

import {
  STANDING_REASONS,
  type DeviceFaultInfo,
  type LaneOffset,
  type Position,
  type VehicleDTO,
  type VehicleType,
} from "./index";

/** WebSocket subprotocol a client offers to receive binary vehicle frames. */
export const BINARY_VEHICLES_PROTOCOL = "moveet.vehicles.v1";

export const VEHICLE_FRAME_HEADER_BYTES = 16;
export const VEHICLE_FRAME_RECORD_BYTES = 20;

/** Divide the integer coordinate columns by this to get degrees. */
export const VEHICLE_FRAME_DEGREE_SCALE = 1e7;
/** Divide the speed and heading columns by this to get km/h and degrees. */
export const VEHICLE_FRAME_CENTI = 100;
/** Divide the offsets in `paths` by this to get degrees (about 10 cm). */
export const VEHICLE_FRAME_PATH_SCALE = 1e6;

/** Multiply the numbers in `lanes` by these to get metres and degrees. */
export const VEHICLE_FRAME_LANE_METERS = 0.15;
export const VEHICLE_FRAME_LANE_DEGREES = 1.5;
/** Numbers per vehicle in `lanes`: east, north, turn. */
export const VEHICLE_FRAME_LANE_SIZE = 3;
/** In place of "east" for a vehicle that has no lane offset. */
const NO_LANE = -128;

const MAGIC = 0x3156564d; // "MVV1"

/** The part of a vehicle that rarely changes, keyed by its wire handle. */
export interface VehicleDefinition {
  handle: number;
  id: string;
  name: string;
  type: VehicleType;
  fleetId?: string;
}

/** Fields only a vehicle with a device-fault profile carries. */
export interface VehicleFrameSample {
  /** Index of the vehicle in this frame's columns. */
  index: number;
  timestamp?: number;
  faults?: DeviceFaultInfo;
}

/** When the vehicles of a frame were where it puts them. */
export interface VehicleFrameTimes {
  /**
   * Epoch ms on a clock of the simulator that advances evenly from one frame to
   * the next, whatever the network and the timers do. A vehicle that is not in
   * the frame has not moved, unless it is `gone`.
   */
  at: number;
  /** When they set off from the positions this client was last sent. */
  from: number;
}

export interface VehicleFrameTail extends Partial<VehicleFrameTimes> {
  /** Vehicles this client has not been told about, or that changed since. */
  vehicles?: VehicleDefinition[];
  samples?: VehicleFrameSample[];
  /**
   * The corners vehicles went around since `from`, one run of numbers per
   * vehicle: its index in the columns, the number of corners, then latitude and
   * longitude of each, as offsets from the vehicle's position in this frame.
   */
  paths?: number[];
  /**
   * `VehicleDTO.laneOffset` of the vehicles in the columns, without the `outside`
   * ones: three signed bytes each, as base64. East and north in steps of
   * {@link VEHICLE_FRAME_LANE_METERS}, the turn in steps of
   * {@link VEHICLE_FRAME_LANE_DEGREES}; an east of -128 for a vehicle without one.
   * The corners in `paths` already have it.
   */
  lanes?: string;
  /**
   * `VehicleDTO.standing` of the vehicles that have one, two numbers each: the
   * index in the columns and the place of the reason in `STANDING_REASONS`.
   */
  standing?: number[];
  /**
   * `VehicleDTO.altitude` in whole metres, two values each: the index in the columns
   * and the altitude, or null for a vehicle that no longer has one. Only of vehicles
   * whose altitude is not what this client was last told: it changes slowly, so it is
   * not worth a column. The others keep theirs.
   */
  altitudes?: (number | null)[];
  /** Indexes of vehicles that did not drive here from where they were last sent. */
  jumps?: number[];
  /** Handles of vehicles this client no longer gets every move of. */
  gone?: number[];
  /**
   * How many vehicles at the end of the columns are outside the subscribed area
   * (`SubscribeFilter.outside`). They come every few steps, too seldom to draw.
   */
  outside?: number;
}

/** How the vehicles of a frame moved, for {@link encodeVehicleFrame}. */
export interface VehicleFrameMotion {
  times?: VehicleFrameTimes;
  /** Corners passed, by index into the vehicles. */
  paths?: ReadonlyArray<readonly Position[] | undefined>;
  jumps?: readonly number[];
  /** Altitudes to tell, by index into the vehicles; undefined where there is no news. */
  altitudes?: ReadonlyArray<number | null | undefined>;
  gone?: readonly number[];
  outside?: number;
}

/** A decoded frame. The columns are views into the received buffer. */
export interface VehicleFrame {
  epoch: number;
  count: number;
  handles: Uint32Array;
  lat: Int32Array;
  lng: Int32Array;
  eta: Float32Array;
  speed: Uint16Array;
  heading: Uint16Array;
  definitions: VehicleDefinition[];
  samples: VehicleFrameSample[];
  /** Absent when the server does not say. */
  times?: VehicleFrameTimes;
  /** Lane offsets as sent, see {@link VehicleFrameTail.lanes}; absent when no vehicle has one. */
  lanes?: Int8Array;
  /** As sent, see {@link VehicleFrameTail.standing}. */
  standing: number[];
  /** As sent, see {@link VehicleFrameTail.altitudes}. */
  altitudes: (number | null)[];
  paths: number[];
  jumps: number[];
  gone: number[];
  outside: number;
}

function isEncodable(v: VehicleDTO): boolean {
  return (
    Number.isFinite(v.position[0]) &&
    Number.isFinite(v.position[1]) &&
    Number.isFinite(v.speed) &&
    Number.isFinite(v.heading)
  );
}

/**
 * Encode `vehicles` (with `handles[i]` naming `vehicles[i]`) into one frame.
 * Vehicles with a non-finite position, speed or heading are left out: the
 * layout cannot express them and every client discards them anyway.
 */
export function encodeVehicleFrame(
  epoch: number,
  vehicles: readonly VehicleDTO[],
  handles: ArrayLike<number>,
  definitions: VehicleDefinition[],
  motion: VehicleFrameMotion = {}
): Uint8Array<ArrayBuffer> {
  if (!vehicles.every(isEncodable)) {
    const keep = vehicles.flatMap((v, i) => (isEncodable(v) ? [i] : []));
    return encodeVehicleFrame(
      epoch,
      keep.map((i) => vehicles[i]),
      keep.map((i) => handles[i]),
      definitions,
      {
        ...motion,
        paths: motion.paths && keep.map((i) => motion.paths?.[i]),
        altitudes: motion.altitudes && keep.map((i) => motion.altitudes?.[i]),
        jumps: motion.jumps?.map((i) => keep.indexOf(i)).filter((i) => i >= 0),
        outside: keep.filter((i) => i >= vehicles.length - (motion.outside ?? 0)).length,
      }
    );
  }

  const n = vehicles.length;
  const samples: VehicleFrameSample[] = [];
  const standing: number[] = [];
  for (let i = 0; i < n; i++) {
    const { timestamp, faults, standing: reason } = vehicles[i];
    if (reason) standing.push(i, STANDING_REASONS.indexOf(reason));
    if (timestamp !== undefined || faults) samples.push({ index: i, timestamp, faults });
  }
  const tail: VehicleFrameTail = { ...motion.times };
  const paths = encodePaths(vehicles, motion.paths);
  if (paths.length > 0) tail.paths = paths;
  const lanes = encodeLanes(vehicles, n - (motion.outside ?? 0));
  if (lanes) tail.lanes = lanes;
  if (standing.length > 0) tail.standing = standing;
  const altitudes = (motion.altitudes ?? []).flatMap((metres, i) =>
    metres === undefined ? [] : [i, metres]
  );
  if (altitudes.length > 0) tail.altitudes = altitudes;
  if (motion.jumps?.length) tail.jumps = [...motion.jumps];
  if (motion.gone?.length) tail.gone = [...motion.gone];
  if (motion.outside) tail.outside = motion.outside;
  if (definitions.length > 0) tail.vehicles = definitions;
  if (samples.length > 0) tail.samples = samples;
  const tailBytes =
    Object.keys(tail).length > 0
      ? new TextEncoder().encode(JSON.stringify(tail))
      : new Uint8Array(0);

  const bytes = new Uint8Array(
    VEHICLE_FRAME_HEADER_BYTES + n * VEHICLE_FRAME_RECORD_BYTES + tailBytes.length
  );
  new Uint32Array(bytes.buffer, 0, 4).set([MAGIC, epoch, n, tailBytes.length]);
  const columns = columnsOf(bytes.buffer, 0, n);
  for (let i = 0; i < n; i++) {
    const v = vehicles[i];
    columns.handles[i] = handles[i];
    columns.lat[i] = Math.round(v.position[0] * VEHICLE_FRAME_DEGREE_SCALE);
    columns.lng[i] = Math.round(v.position[1] * VEHICLE_FRAME_DEGREE_SCALE);
    columns.eta[i] = v.etaSeconds ?? Number.NaN;
    columns.speed[i] = Math.min(65535, Math.max(0, Math.round(v.speed * VEHICLE_FRAME_CENTI)));
    columns.heading[i] = (Math.round((v.heading % 360) * VEHICLE_FRAME_CENTI) + 36000) % 36000;
  }
  bytes.set(tailBytes, bytes.length - tailBytes.length);
  return bytes;
}

function encodeLanes(vehicles: readonly VehicleDTO[], count: number): string | undefined {
  const bytes = new Uint8Array(count * VEHICLE_FRAME_LANE_SIZE);
  const lanes = new Int8Array(bytes.buffer);
  const steps = (value: number, step: number) =>
    Math.max(-127, Math.min(127, Math.round(value / step)));
  let any = false;
  for (let i = 0; i < count; i++) {
    const at = i * VEHICLE_FRAME_LANE_SIZE;
    const { laneOffset } = vehicles[i];
    if (!laneOffset) {
      lanes[at] = NO_LANE;
      continue;
    }
    any = true;
    lanes[at] = steps(laneOffset[0], VEHICLE_FRAME_LANE_METERS);
    lanes[at + 1] = steps(laneOffset[1], VEHICLE_FRAME_LANE_METERS);
    lanes[at + 2] = steps(laneOffset[2], VEHICLE_FRAME_LANE_DEGREES);
  }
  if (!any) return undefined;
  // In pieces: a call takes only so many arguments.
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

function decodeLanes(base64: string): Int8Array {
  const binary = atob(base64);
  const lanes = new Int8Array(binary.length);
  for (let i = 0; i < binary.length; i++) lanes[i] = binary.charCodeAt(i);
  return lanes;
}

/** Whether `lanes` of a frame says something of its `i`-th vehicle. */
export function hasLaneOffset(lanes: Int8Array, i: number): boolean {
  const at = i * VEHICLE_FRAME_LANE_SIZE;
  return at < lanes.length && lanes[at] !== NO_LANE;
}

function laneOffsetAt({ lanes }: VehicleFrame, i: number): LaneOffset | undefined {
  if (!lanes || !hasLaneOffset(lanes, i)) return undefined;
  const at = i * VEHICLE_FRAME_LANE_SIZE;
  return [
    lanes[at] * VEHICLE_FRAME_LANE_METERS,
    lanes[at + 1] * VEHICLE_FRAME_LANE_METERS,
    lanes[at + 2] * VEHICLE_FRAME_LANE_DEGREES,
  ];
}

function encodePaths(vehicles: readonly VehicleDTO[], paths: VehicleFrameMotion["paths"]) {
  const out: number[] = [];
  paths?.forEach((path, i) => {
    if (!path?.length) return;
    const [lat, lng] = vehicles[i].position;
    out.push(i, path.length);
    for (const corner of path) {
      out.push(
        Math.round((corner[0] - lat) * VEHICLE_FRAME_PATH_SCALE),
        Math.round((corner[1] - lng) * VEHICLE_FRAME_PATH_SCALE)
      );
    }
  });
  return out;
}

function columnsOf(buffer: ArrayBuffer, offset: number, n: number) {
  const at = offset + VEHICLE_FRAME_HEADER_BYTES;
  return {
    handles: new Uint32Array(buffer, at, n),
    lat: new Int32Array(buffer, at + 4 * n, n),
    lng: new Int32Array(buffer, at + 8 * n, n),
    eta: new Float32Array(buffer, at + 12 * n, n),
    speed: new Uint16Array(buffer, at + 16 * n, n),
    heading: new Uint16Array(buffer, at + 18 * n, n),
  };
}

/**
 * Open a received frame. Returns null for anything that is not a complete,
 * well-formed frame, so a client can drop it and carry on.
 */
export function decodeVehicleFrame(data: ArrayBuffer | Uint8Array): VehicleFrame | null {
  let bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength < VEHICLE_FRAME_HEADER_BYTES) return null;
  // Typed-array views need an aligned start. Browsers always deliver one;
  // a slice of a pooled Node buffer may not be. (Copied with the constructor
  // because `Buffer.slice` returns another view of the same memory.)
  if (bytes.byteOffset % 4 !== 0) bytes = new Uint8Array(bytes);
  const buffer = bytes.buffer as ArrayBuffer;
  const [magic, epoch, count, tailLength] = new Uint32Array(buffer, bytes.byteOffset, 4);
  if (magic !== MAGIC) return null;
  const tailStart = VEHICLE_FRAME_HEADER_BYTES + count * VEHICLE_FRAME_RECORD_BYTES;
  if (bytes.byteLength !== tailStart + tailLength) return null;

  let tail: VehicleFrameTail = {};
  let lanes: Int8Array | undefined;
  if (tailLength > 0) {
    try {
      tail = JSON.parse(new TextDecoder().decode(bytes.subarray(tailStart))) as VehicleFrameTail;
      if (tail.lanes) lanes = decodeLanes(tail.lanes);
    } catch {
      return null;
    }
  }
  return {
    epoch,
    count,
    ...columnsOf(buffer, bytes.byteOffset, count),
    definitions: tail.vehicles ?? [],
    samples: tail.samples ?? [],
    times:
      tail.at !== undefined && tail.from !== undefined
        ? { at: tail.at, from: tail.from }
        : undefined,
    lanes,
    standing: tail.standing ?? [],
    altitudes: tail.altitudes ?? [],
    paths: tail.paths ?? [],
    jumps: tail.jumps ?? [],
    gone: tail.gone ?? [],
    outside: tail.outside ?? 0,
  };
}

/** Turns the frames of one connection back into the DTOs the JSON feed carries. */
export class VehicleFrameReader {
  private epoch: number | undefined;
  private readonly roster = new Map<number, VehicleDefinition>();
  private readonly altitudes = new Map<number, number>();

  /** Returns null when `data` is not a vehicle frame. */
  read(data: ArrayBuffer | Uint8Array): VehicleDTO[] | null {
    const frame = decodeVehicleFrame(data);
    if (!frame) return null;
    if (frame.epoch !== this.epoch) {
      this.roster.clear();
      this.altitudes.clear();
      this.epoch = frame.epoch;
    }
    for (const definition of frame.definitions) this.roster.set(definition.handle, definition);

    const samples = new Map(frame.samples.map((sample) => [sample.index, sample]));
    const standing = new Map<number, number>();
    for (let k = 0; k < frame.standing.length; k += 2) {
      standing.set(frame.standing[k], frame.standing[k + 1]);
    }
    for (let k = 0; k < frame.altitudes.length; k += 2) {
      const handle = frame.handles[frame.altitudes[k] as number];
      const metres = frame.altitudes[k + 1];
      if (metres === null) this.altitudes.delete(handle);
      else this.altitudes.set(handle, metres);
    }
    const vehicles: VehicleDTO[] = [];
    for (let i = 0; i < frame.count; i++) {
      const definition = this.roster.get(frame.handles[i]);
      if (!definition) continue;
      const { id, name, type, fleetId } = definition;
      const vehicle: VehicleDTO = {
        id,
        name,
        type,
        position: [
          frame.lat[i] / VEHICLE_FRAME_DEGREE_SCALE,
          frame.lng[i] / VEHICLE_FRAME_DEGREE_SCALE,
        ],
        speed: frame.speed[i] / VEHICLE_FRAME_CENTI,
        heading: frame.heading[i] / VEHICLE_FRAME_CENTI,
      };
      if (fleetId !== undefined) vehicle.fleetId = fleetId;
      const laneOffset = laneOffsetAt(frame, i);
      if (laneOffset) vehicle.laneOffset = laneOffset;
      const altitude = this.altitudes.get(frame.handles[i]);
      if (altitude !== undefined) vehicle.altitude = altitude;
      if (!Number.isNaN(frame.eta[i])) vehicle.etaSeconds = frame.eta[i];
      const reason = STANDING_REASONS[standing.get(i) ?? -1];
      if (reason) vehicle.standing = reason;
      const sample = samples.get(i);
      if (sample?.timestamp !== undefined) vehicle.timestamp = sample.timestamp;
      if (sample?.faults) vehicle.faults = sample.faults;
      vehicles.push(vehicle);
    }
    return vehicles;
  }
}
