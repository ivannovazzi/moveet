/**
 * Shared vehicle store: the single source of truth for live vehicles.
 *
 * Two consumers at different speeds:
 * - the map layers read the columns directly on every animation frame (fast)
 * - React (control panel) copies out a throttled view, once a second (slow)
 *
 * Every vehicle occupies a slot, and what moves lives in one typed array per
 * field, indexed by slot. That is the form binary WebSocket frames arrive in
 * and the form the GPU buffers are filled from, so an update of 10,000 vehicles
 * creates no objects on its way to the map. `VehicleDTO`s are only built for
 * callers that ask for them.
 */
import {
  STANDING_REASONS,
  VEHICLE_FRAME_CENTI,
  VEHICLE_FRAME_DEGREE_SCALE,
  VEHICLE_FRAME_LANE_DEGREES,
  VEHICLE_FRAME_LANE_METERS,
  VEHICLE_FRAME_LANE_SIZE,
  VEHICLE_FRAME_PATH_SCALE,
  VEHICLE_LENGTH_M,
  hasLaneOffset,
  type LaneOffset,
  type VehicleDefinition,
  type VehicleFrame,
} from "@moveet/shared-types";
import type { Position, VehicleDTO } from "@/types";
import { VehicleMotion } from "../Map/Vehicle/vehicleMotion";

type Listener = () => void;

/** Where a vehicle was reported, oldest first, and the times the reports are for. */
interface Trail {
  points: Position[];
  times: number[];
}

/** What a vehicle is, as opposed to where it is. Replaced on change, never mutated. */
export type VehicleInfo = Pick<VehicleDTO, "id" | "name" | "type" | "fleetId">;

/** A vehicle as it arrives: recordings made before names were kept have none. */
type IncomingInfo = Pick<VehicleDTO, "id" | "fleetId"> & Partial<Pick<VehicleDTO, "name" | "type">>;

/** What a vehicle is drawn as when nothing says what it is. */
const DEFAULT_TYPE: VehicleDTO["type"] = "car";

/** Fields only vehicles with a device-fault profile report. */
type VehicleSample = Pick<VehicleDTO, "timestamp" | "faults">;

const INITIAL_SLOTS = 256;
const METERS_PER_DEGREE = 111_320;

class VehicleStore {
  /** Position in degrees, speed in km/h, compass heading in degrees, by slot. */
  lat = new Float64Array(INITIAL_SLOTS);
  lng = new Float64Array(INITIAL_SLOTS);
  speed = new Float64Array(INITIAL_SLOTS);
  heading = new Float64Array(INITIAL_SLOTS);
  /**
   * Where that is on the road: the middle of the vehicle in its lane, and the way
   * it points there. The map draws vehicles there; everything else goes by the
   * position. Without a lane it is the position, which is the front bumper.
   */
  roadLat = new Float64Array(INITIAL_SLOTS);
  roadLng = new Float64Array(INITIAL_SLOTS);
  roadHeading = new Float64Array(INITIAL_SLOTS);
  /** How far the front bumper is ahead of that point, m. */
  bumper = new Float32Array(INITIAL_SLOTS);
  /** Seconds to the end of the route; NaN without one. */
  eta = new Float64Array(INITIAL_SLOTS);
  /** Metres above sea level; NaN on a map without heights. */
  altitude = new Float64Array(INITIAL_SLOTS);
  /** Why it stands still, as its place in `STANDING_REASONS` plus one; 0 when not said. */
  standing = new Uint8Array(INITIAL_SLOTS);
  /** Counts the vehicles a slot has held, to tell a reused slot from an update. */
  generation = new Uint32Array(INITIAL_SLOTS);
  /**
   * How the vehicles got there, by slot. Fed here and not by the map's frame
   * loop: two updates can arrive between two frames, and the way matters.
   */
  readonly motion = new VehicleMotion();

  private slotById = new Map<string, number>();
  private infos: (VehicleInfo | undefined)[] = [];
  private samples = new Map<number, VehicleSample>();
  private freeSlots: number[] = [];

  /** DTOs handed out by `getAll`, by slot; undefined once out of date. */
  private dtos: (VehicleDTO | undefined)[] = [];
  private dtoById = new Map<string, VehicleDTO>();
  private dtosStale = false;

  /** Binary frames name vehicles by handle, which means something per epoch. */
  private epoch: number | undefined;
  private definitions: (VehicleDefinition | undefined)[] = [];
  private slotByHandle: (number | undefined)[] = [];

  private listeners = new Set<Listener>();
  private version = 0;
  private trails = new Map<string, Trail>();
  private trailCapacity = 60;
  private trailUsers = 0;
  private pending: VehicleDTO[] = [];
  private pendingSince = 0;
  /** Corners of the vehicle being read from a frame, latitude and longitude. */
  private corners = new Float64Array(64);

  /**
   * Queue an incoming WS update. Queued updates are applied together in a
   * single synchronous pass right before the next store read (RAF frame or
   * React throttle tick), so readers never observe a partially-applied batch.
   */
  enqueue(vehicle: VehicleDTO): void {
    if (this.pending.length === 0) this.pendingSince = performance.now();
    this.pending.push(vehicle);
  }

  /** Apply all queued WS updates atomically. */
  private flushPending(): void {
    if (this.pending.length === 0) return;
    const batch = this.pending;
    this.pending = [];
    this.motion.begin(undefined, this.pendingSince);
    for (const v of batch) this.take(v);
  }

  /** Apply one vehicle: fast, no React involvement. */
  set(vehicle: VehicleDTO): void {
    this.motion.begin(undefined, performance.now());
    this.take(vehicle);
  }

  private take(vehicle: VehicleDTO): void {
    const slot = this.write(vehicle);
    this.reportMotion(slot, false);
    this.recordTrail(vehicle.id, slot);
    this.version++;
  }

  private reportMotion(slot: number, jumped: boolean, cornerCount = 0): void {
    this.motion.report(
      slot,
      this.generation[slot],
      this.roadLat[slot],
      this.roadLng[slot],
      this.roadHeading[slot],
      this.speed[slot],
      jumped,
      this.corners,
      cornerCount
    );
  }

  /** Apply a binary frame, straight from its columns into the store's. */
  applyFrame(frame: VehicleFrame): void {
    this.flushPending();
    if (frame.epoch !== this.epoch) {
      this.epoch = frame.epoch;
      this.definitions = [];
      this.slotByHandle = [];
      this.altitude.fill(Number.NaN);
    }
    for (const definition of frame.definitions) {
      this.definitions[definition.handle] = definition;
      this.slotByHandle[definition.handle] = this.place(definition);
    }
    this.motion.begin(frame.times, performance.now());
    // Both lists are in the order of the columns.
    const { paths, jumps } = frame;
    let path = 0;
    let jump = 0;
    const inside = frame.count - frame.outside;
    for (let i = 0; i < frame.count; i++) {
      const pathAt = path;
      const cornerCount = paths[path] === i ? paths[path + 1] : 0;
      if (cornerCount > 0) path += 2 + 2 * cornerCount;
      const jumped = jumps[jump] === i;
      if (jumped) jump++;
      const handle = frame.handles[i];
      const definition = this.definitions[handle];
      if (!definition) continue;
      let slot = this.slotByHandle[handle];
      // The vehicle may have left the store since (a reset, a map change).
      if (slot === undefined || this.infos[slot]?.id !== definition.id) {
        slot = this.place(definition);
        this.slotByHandle[handle] = slot;
      }
      this.lat[slot] = frame.lat[i] / VEHICLE_FRAME_DEGREE_SCALE;
      this.lng[slot] = frame.lng[i] / VEHICLE_FRAME_DEGREE_SCALE;
      this.speed[slot] = frame.speed[i] / VEHICLE_FRAME_CENTI;
      this.heading[slot] = frame.heading[i] / VEHICLE_FRAME_CENTI;
      this.eta[slot] = frame.eta[i];
      this.standing[slot] = 0;
      const lane = i * VEHICLE_FRAME_LANE_SIZE;
      if (frame.lanes && hasLaneOffset(frame.lanes, i)) {
        this.placeOnRoad(slot, [
          frame.lanes[lane] * VEHICLE_FRAME_LANE_METERS,
          frame.lanes[lane + 1] * VEHICLE_FRAME_LANE_METERS,
          frame.lanes[lane + 2] * VEHICLE_FRAME_LANE_DEGREES,
        ]);
      } else {
        this.placeOnRoad(slot);
      }
      if (i < inside) {
        this.readCorners(paths, pathAt + 2, cornerCount, slot);
        this.reportMotion(slot, jumped, cornerCount);
      } else {
        this.motion.lose(slot, this.generation[slot]);
      }
      this.dtos[slot] = undefined;
      if (this.samples.size > 0) this.samples.delete(slot);
      this.recordTrail(definition.id, slot);
    }
    for (const { index, timestamp, faults } of frame.samples) {
      const slot = this.slotByHandle[frame.handles[index]];
      if (slot !== undefined) this.samples.set(slot, { timestamp, faults });
    }
    for (let k = 0; k < frame.standing.length; k += 2) {
      const slot = this.slotByHandle[frame.handles[frame.standing[k]]];
      if (slot !== undefined) this.standing[slot] = frame.standing[k + 1] + 1;
    }
    for (let k = 0; k < frame.altitudes.length; k += 2) {
      const slot = this.slotByHandle[frame.handles[frame.altitudes[k] as number]];
      if (slot !== undefined) this.altitude[slot] = frame.altitudes[k + 1] ?? Number.NaN;
    }
    for (const handle of frame.gone) {
      const slot = this.slotByHandle[handle];
      if (slot !== undefined && this.infos[slot]?.id === this.definitions[handle]?.id) {
        this.motion.lose(slot, this.generation[slot]);
      }
    }
    this.dtosStale = true;
    this.version++;
  }

  /** Corners travel as offsets from where the vehicle is now. */
  private readCorners(paths: number[], at: number, count: number, slot: number): void {
    if (count * 2 > this.corners.length) this.corners = new Float64Array(count * 2);
    for (let i = 0; i < count * 2; i += 2) {
      this.corners[i] = this.lat[slot] + paths[at + i] / VEHICLE_FRAME_PATH_SCALE;
      this.corners[i + 1] = this.lng[slot] + paths[at + i + 1] / VEHICLE_FRAME_PATH_SCALE;
    }
  }

  /** Remove a single vehicle and its trail data (e.g. on despawn). */
  remove(id: string): void {
    this.release(id);
    this.trails.delete(id);
    this.version++;
  }

  /** Bulk replace (e.g. on reset / initial load). */
  replace(vehicles: VehicleDTO[]): void {
    // Drop queued updates — they predate the replacement and would
    // otherwise be re-applied on the next read, overwriting fresh state.
    this.pending = [];
    this.trails.clear();
    // A vehicle that is still there keeps its slot, so the map carries on
    // from where it drew it. The id index is rebuilt in the new order.
    const kept = new Set(vehicles.map((v) => v.id));
    for (const id of [...this.slotById.keys()]) {
      if (!kept.has(id)) this.release(id);
    }
    // Hand free slots out from the bottom, so that the columns stay as short as
    // the fleet and a new fleet is laid out in the order it came in.
    this.freeSlots.sort((a, b) => b - a);
    while (this.freeSlots.length > 0 && this.freeSlots[0] === this.infos.length - 1) {
      this.freeSlots.shift();
      this.infos.pop();
    }
    const slots = this.slotById;
    this.slotById = new Map();
    this.dtoById.clear();
    if (!this.motion.isTimed) this.motion.begin(undefined, performance.now());
    for (const v of vehicles) {
      const slot = slots.get(v.id);
      if (slot !== undefined) this.slotById.set(v.id, slot);
      const at = this.write(v);
      this.motion.settle(
        at,
        this.generation[at],
        this.roadLat[at],
        this.roadLng[at],
        this.roadHeading[at],
        this.speed[at]
      );
    }
    this.version++;
    this.notify();
  }

  // ─── Slots ────────────────────────────────────────────────────────

  /** One past the highest slot in use. Free slots below it have no info. */
  get slots(): number {
    return this.infos.length;
  }

  /** Number of vehicles. */
  get size(): number {
    this.flushPending();
    return this.slotById.size;
  }

  infoAt(slot: number): VehicleInfo | undefined {
    return this.infos[slot];
  }

  /** The slot a vehicle occupies, or undefined when it is not in the store. */
  slotOf(id: string): number | undefined {
    this.flushPending();
    return this.slotById.get(id);
  }

  /** Every `[id, slot]`, in the order the vehicles arrived. */
  entries(): IterableIterator<[string, number]> {
    this.flushPending();
    return this.slotById.entries();
  }

  /** Copy a vehicle's current state into `target`, overwriting all of it. */
  read(slot: number, target: VehicleDTO): void {
    const info = this.infos[slot];
    if (!info) return;
    const sample = this.samples.get(slot);
    target.id = info.id;
    target.name = info.name;
    target.type = info.type;
    target.position[0] = this.lat[slot];
    target.position[1] = this.lng[slot];
    target.speed = this.speed[slot];
    target.heading = this.heading[slot];
    setOptional(target, "fleetId", info.fleetId);
    setOptional(target, "etaSeconds", Number.isNaN(this.eta[slot]) ? undefined : this.eta[slot]);
    const altitude = this.altitude[slot];
    setOptional(target, "altitude", Number.isNaN(altitude) ? undefined : altitude);
    setOptional(target, "standing", STANDING_REASONS[this.standing[slot] - 1]);
    setOptional(target, "timestamp", sample?.timestamp);
    setOptional(target, "faults", sample?.faults);
  }

  private slotFor(id: string): number {
    const known = this.slotById.get(id);
    if (known !== undefined) return known;
    const slot = this.freeSlots.pop() ?? this.infos.length;
    if (slot >= this.lat.length) this.grow();
    this.generation[slot]++;
    this.altitude[slot] = Number.NaN;
    this.slotById.set(id, slot);
    return slot;
  }

  /**
   * Seat a vehicle and note what it is. An update without a name or a type, as
   * replayed from an older recording, leaves what is known alone; a vehicle
   * nobody has named goes by its id.
   */
  private place(info: IncomingInfo): number {
    const { id, fleetId } = info;
    const slot = this.slotFor(id);
    const held = this.infos[slot];
    const known = held?.id === id ? held : undefined;
    const name = info.name ?? known?.name ?? id;
    const type = info.type ?? known?.type ?? DEFAULT_TYPE;
    if (known?.name !== name || known.type !== type || known.fleetId !== fleetId) {
      this.infos[slot] = { id, name, type, fleetId };
    }
    return slot;
  }

  private release(id: string): void {
    const slot = this.slotById.get(id);
    if (slot === undefined) return;
    this.slotById.delete(id);
    this.dtoById.delete(id);
    this.infos[slot] = undefined;
    this.dtos[slot] = undefined;
    this.samples.delete(slot);
    this.freeSlots.push(slot);
  }

  private write(vehicle: VehicleDTO): number {
    const { id, position, speed, heading, altitude, etaSeconds, standing } = vehicle;
    const { timestamp, faults, laneOffset } = vehicle;
    const slot = this.place(vehicle);
    this.lat[slot] = position[0];
    this.lng[slot] = position[1];
    this.speed[slot] = speed ?? 0;
    this.heading[slot] = heading ?? 0;
    this.altitude[slot] = altitude ?? Number.NaN;
    this.eta[slot] = etaSeconds ?? Number.NaN;
    this.standing[slot] = standing ? STANDING_REASONS.indexOf(standing) + 1 : 0;
    this.placeOnRoad(slot, laneOffset);
    if (timestamp !== undefined || faults) this.samples.set(slot, { timestamp, faults });
    else this.samples.delete(slot);
    const { name, type } = this.infos[slot] as VehicleInfo;
    const dto = vehicle.name && vehicle.type ? vehicle : { ...vehicle, name, type };
    this.dtos[slot] = dto;
    this.dtoById.set(id, dto);
    return slot;
  }

  /** From where the vehicle is, on the middle of the road, to where it is drawn. */
  private placeOnRoad(slot: number, lane?: LaneOffset): void {
    const [east, north, turn] = lane ?? [0, 0, 0];
    const type = this.infos[slot]?.type ?? DEFAULT_TYPE;
    this.bumper[slot] = lane ? VEHICLE_LENGTH_M[type] / 2 : 0;
    const lat = this.lat[slot];
    const lng = this.lng[slot];
    this.roadLat[slot] = lat + north / METERS_PER_DEGREE;
    this.roadLng[slot] = lng + east / (METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180));
    this.roadHeading[slot] = this.heading[slot] + turn;
  }

  private grow(): void {
    const size = this.lat.length * 2;
    const widen = (from: Float64Array) => {
      const to = new Float64Array(size);
      to.set(from);
      return to;
    };
    this.lat = widen(this.lat);
    this.lng = widen(this.lng);
    this.speed = widen(this.speed);
    this.heading = widen(this.heading);
    this.altitude = widen(this.altitude);
    this.eta = widen(this.eta);
    this.roadLat = widen(this.roadLat);
    this.roadLng = widen(this.roadLng);
    this.roadHeading = widen(this.roadHeading);
    const bumper = new Float32Array(size);
    bumper.set(this.bumper);
    this.bumper = bumper;
    const standing = new Uint8Array(size);
    standing.set(this.standing);
    this.standing = standing;
    const generation = new Uint32Array(size);
    generation.set(this.generation);
    this.generation = generation;
  }

  // ─── DTOs ─────────────────────────────────────────────────────────

  /** One vehicle as a DTO. */
  get(id: string): VehicleDTO | undefined {
    const slot = this.slotOf(id);
    return slot === undefined ? undefined : this.dtoAt(slot);
  }

  /**
   * Every vehicle as a DTO, by id. Builds the ones that changed since the last
   * call, so it is not for per-frame use: read the columns instead.
   */
  getAll(): Map<string, VehicleDTO> {
    this.flushPending();
    if (this.dtosStale) {
      this.dtosStale = false;
      for (const [id, slot] of this.slotById) this.dtoById.set(id, this.dtoAt(slot));
    }
    return this.dtoById;
  }

  private dtoAt(slot: number): VehicleDTO {
    let dto = this.dtos[slot];
    if (!dto) {
      dto = { position: [0, 0] } as unknown as VehicleDTO;
      this.read(slot, dto);
      this.dtos[slot] = dto;
    }
    return dto;
  }

  getVersion(): number {
    this.flushPending();
    return this.version;
  }

  // ─── Trails ───────────────────────────────────────────────────────

  /**
   * Record trails until the returned function is called. Nothing is recorded
   * while nobody asks: a trail is up to 120 positions per vehicle, which only
   * the breadcrumb layer ever looks at. A trail starts at the vehicle's
   * position when recording begins.
   */
  retainTrails(): () => void {
    const entries = this.entries(); // applies what is queued before recording starts
    if (this.trailUsers++ === 0) {
      for (const [id, slot] of entries) {
        this.recordTrail(id, slot);
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.trailUsers === 0) this.trails.clear();
    };
  }

  private recordTrail(id: string, slot: number): void {
    if (this.trailUsers === 0) return;
    let trail = this.trails.get(id);
    if (!trail) {
      trail = { points: [], times: [] };
      this.trails.set(id, trail);
    }
    trail.points.push([this.roadLat[slot], this.roadLng[slot]]);
    trail.times.push(this.motion.reportedAt);
    this.trimTrail(trail);
  }

  private trimTrail({ points, times }: Trail): void {
    const excess = points.length - this.trailCapacity;
    if (excess <= 0) return;
    points.splice(0, excess);
    times.splice(0, excess);
  }

  /** Where the vehicle is drawn now, which is a little behind its last report. */
  getDrawnPosition(vehicleId: string): Position | undefined {
    const slot = this.slotOf(vehicleId);
    if (slot === undefined) return undefined;
    if (!this.motion.locate(slot)) return [this.roadLat[slot], this.roadLng[slot]];
    return [this.motion.at[0], this.motion.at[1]];
  }

  /** The way it drives there, degrees. Its last report can be around the next corner. */
  getDrawnHeading(vehicleId: string): number | undefined {
    const slot = this.slotOf(vehicleId);
    if (slot === undefined) return undefined;
    return this.motion.locate(slot) ? this.motion.course(slot) : this.roadHeading[slot];
  }

  /** Get trail positions for a specific vehicle. */
  getTrail(vehicleId: string): Position[] {
    this.flushPending();
    return this.trails.get(vehicleId)?.points ?? [];
  }

  /** The vehicles that have a trail. */
  getTrailIds(): Iterable<string> {
    this.flushPending();
    return this.trails.keys();
  }

  /**
   * The trail up to where the vehicle is drawn. Vehicles are drawn a little
   * behind their last report, and the trail would run ahead of them.
   */
  getDrawnTrail(vehicleId: string): Position[] {
    this.flushPending();
    const trail = this.trails.get(vehicleId);
    const slot = this.slotOf(vehicleId);
    if (!trail || slot === undefined) return [];
    if (!this.motion.locate(slot)) return trail.points;
    const { shownAt, at } = this.motion;
    let count = trail.points.length;
    while (count > 0 && trail.times[count - 1] > shownAt) count--;
    const drawn = trail.points.slice(0, count);
    drawn.push([at[0], at[1]]);
    return drawn;
  }

  /** Set the maximum trail length (number of positions kept). */
  setTrailCapacity(n: number): void {
    this.trailCapacity = n;
    // Trim existing trails that exceed the new capacity
    for (const trail of this.trails.values()) this.trimTrail(trail);
  }

  /** Remove all trail data. */
  clearTrails(): void {
    this.trails.clear();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(): void {
    for (const l of this.listeners) l();
  }
}

/** Assign an optional field, without adding the key just to say it is absent. */
function setOptional<
  K extends "fleetId" | "altitude" | "etaSeconds" | "standing" | "timestamp" | "faults",
>(target: VehicleDTO, key: K, value: VehicleDTO[K]): void {
  if (value !== undefined || key in target) target[key] = value;
}

export const vehicleStore = new VehicleStore();
