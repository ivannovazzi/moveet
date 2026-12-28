import { laneMiddleMeters, VEHICLE_LENGTH_M } from "@moveet/shared-types";
import type { Edge, LaneOffset, Position, Vehicle } from "../../types";
import { simplifyPath, type LatLng } from "../../utils/simplifyPath";
import type { DriveSide } from "../pathfinding/turns";
import { Ground, type Box } from "./Ground";
import { KERB_M, roadShapeOf } from "./TrafficFlow";

/** Turns are rounded over this much road before and after the junction, m. */
const ROUNDING_M = 6;
/** Sideways drift per metre driven: a lane change takes some 20 m. */
const DRIFT = 0.15;
/** The same at most, to be out of the old lane before the vehicle ahead in it. */
const MAX_DRIFT = 0.5;
/** Fastest a vehicle that is in a hurry to change lanes goes sideways, m/s. */
const MAX_DRIFT_SPEED = 4;
/** Sideways drift of a vehicle that pulls over where it stands, m/s. */
const PULL_OVER_SPEED = 0.6;
/** A vehicle makes for the kerb this far before its destination, m. */
const PULL_OVER_M = 30;
/** Where others stand at the destination, one stops up to this far short of them, m. */
const MAX_SHORT_M = 40;
/** Distance between two spots that are tried, m. */
const SPOT_STEP_M = 1;
/** Kept free around a junction on the way to the destination, m. */
const MOUTH_M = 4;

/** Degrees a vehicle turns into a lane change per metre driven, which is a tight bend. */
const VEER_DEG = 8;

/**
 * Vehicles are held back from a stop line over this much road, and make up for it after it, m.
 * Over less, the gaps in a queue would close, as the first one is held back the most.
 */
const HOLD_BEFORE_M = 70;
const HOLD_AFTER_M = 25;
const MAX_HOLD_M = 8;
/** Room between a waiting vehicle and the road it crosses, m. */
const HOLD_GAP_M = 1;
/** Drawn progress lost or made up for per metre driven. */
const HOLD_RATE = 0.4;
/** The same for one that has to stop short; below 1, or it would be drawn standing. */
const MAX_HOLD_RATE = 0.85;

/** Road that has to be known around a vehicle. */
const AHEAD_M = HOLD_BEFORE_M;
const BEHIND_M = HOLD_AFTER_M + VEHICLE_LENGTH_M.bus + MAX_HOLD_M + MAX_SHORT_M + ROUNDING_M;
const MAX_EDGES_AHEAD = 30;

/** At thousands of times real speed one tick is a drive across the map. */
const MAX_PASSED = 2000;

/** Bends up to this are driven without a corner, degrees. */
const BEND_DEG = 3;
/** Most points looked at on the way of one tick. */
const MAX_STATIONS = 60;

/** A vehicle that is put at the start of its next route is drawn driving there over this much, m. */
const NEXT_ROUTE_M = 50;

const METERS_PER_DEGREE = 111_320;
const RADIANS = Math.PI / 180;

export interface LanePositionsOptions {
  driveSide: () => DriveSide;
  /** The vehicle's lane on its edge, 0 at the kerb; null while it is off the road. */
  laneOf: (vehicle: Vehicle) => number | null;
  /**
   * Hands over the edges the vehicle takes after the one it is on, as far as that
   * is decided, until `take` returns false.
   */
  edgesAhead: (vehicle: Vehicle, take: (edge: Edge) => boolean) => void;
  /**
   * How far the vehicle can drive until it is next to one in another lane, on the
   * side of the kerb or on the other one.
   */
  roomBeside: (vehicle: Vehicle, atKerbSide: boolean) => number;
  /** Whether the vehicle's way ends with the last edge ahead. */
  hasDestination: (vehicle: Vehicle) => boolean;
}

/** What {@link LanePositions.update} tells about a vehicle, until the next time. */
export interface LaneUpdate {
  readonly offset: LaneOffset;
  /** Points on the way since the last update that a straight line would cut. */
  readonly path: readonly Position[];
}

const STRAIGHT: readonly Position[] = Object.freeze([]);

/** Where a vehicle is drawn, and what led there. */
interface Track extends LaneUpdate {
  /** The road behind and under the vehicle, in driving order. */
  edges: Edge[];
  /** Metres of each of them: with those at hand, most edges are never looked at. */
  lengths: number[];
  /** Edges driven to the end since the last update. */
  passed: Edge[];
  /** Position of the vehicle on the last of {@link edges}, 0 to 1. */
  progress: number;
  /** To the driving side, m. */
  lateral: number;
  /** Degrees it points towards the lane it changes to, clockwise. */
  veer: number;
  /** How far the vehicle is drawn behind where it is, m. */
  hold: number;
  offset: LaneOffset;
  path: readonly Position[];
  drawn: LatLng;
  /** Where it stands at the kerb, or will at its destination. */
  spot?: Spot;
}

/** A place at the kerb that is kept for one vehicle. */
interface Spot {
  box: Box;
  /** How far that is behind where the simulation has the vehicle stop, m. */
  hold: number;
}

const lengthOf = (edge: Edge): number => edge.distance * 1000;

/**
 * Where on the road each vehicle is.
 *
 * The simulation moves vehicles along the middle of the road, and that is what
 * distances, geofences and everyone else outside work with. Drawn there, two that
 * meet would pass through each other. So for whoever draws them this adds how far
 * off they are: in their lane on the driving side, half a length back because a
 * position is a front bumper, before the road they wait to cross, at the kerb
 * while they are off the road, and on a rounded line through junctions. Of several
 * with the same destination the later ones stop short of those that stand there.
 *
 * It is worked out here, not on the map, since it takes the lane, the route and
 * the road behind, and has to be the same for every client.
 */
export class LanePositions {
  private readonly tracks = new Map<string, Track>();
  private readonly holds = new WeakMap<Edge, number>();
  private readonly ground = new Ground();
  /** The road around the vehicle that is looked at: one for all of them, in turn. */
  private readonly road = new Road();
  private readonly takeAhead = (edge: Edge): boolean => this.road.goOn(edge);

  constructor(private readonly options: LanePositionsOptions) {}

  /** The vehicle has driven to the end of the edge it is still on. */
  passed({ id, currentEdge }: Vehicle): void {
    const track = this.tracks.get(id);
    if (!track) return;
    track.passed.push(currentEdge);
    // Nobody has asked for ages: it starts afresh when somebody does.
    if (track.passed.length > MAX_PASSED) this.forget(id);
  }

  /** Works out where the vehicle got to, `simMs` after the last update. */
  update(vehicle: Vehicle, simMs: number): LaneUpdate {
    const track = this.tracks.get(vehicle.id);
    if (!track) return this.place(vehicle);
    const last = track.edges.length - 1;
    if (!addDriven(track, vehicle)) return this.place(vehicle);
    const lane = this.options.laneOf(vehicle);
    const stands = track.edges.length === last + 1 && vehicle.progress === track.progress;
    // Only a vehicle that pulls over moves without driving.
    if (stands && lane !== null) {
      track.path = STRAIGHT;
      return track;
    }

    const road = this.roadAround(vehicle, track.edges, track.lengths);
    const hasDestination = this.options.hasDestination(vehicle);
    const from = road.start[last] + track.progress * track.lengths[last];
    const driven = Math.max(0, road.at - from);
    const half = VEHICLE_LENGTH_M[vehicle.type] / 2;

    const target = lateralOf(vehicle, lane, hasDestination && road.left < PULL_OVER_M);
    const kerbDrift = lane === null ? (PULL_OVER_SPEED * simMs) / 1000 : 0;
    const drift = lane === null ? DRIFT : this.driftTo(target, track, vehicle, driven, simMs);
    const lateral = approach(track.lateral, target, drift * driven + kerbDrift);
    const spot = this.spotOf(track, vehicle, lane, hasDestination, driven);
    let hold: number;
    if (spot) {
      const rate = (spot.hold - track.hold) / Math.max(0.1, road.left + driven);
      hold = approach(track.hold, spot.hold, Math.max(HOLD_RATE, rate) * driven);
    } else {
      hold = approach(track.hold, this.holdAt(road.at, hasDestination), HOLD_RATE * driven);
    }

    const fromMiddle = from - half - track.hold;
    const toMiddle = road.at - half - hold;
    const drawn = road.pointAt(toMiddle, lateral);
    track.path = this.pathTo(drawn, track, fromMiddle, toMiddle, lateral);

    // At the kerb a vehicle stands along the road, so there is no pointing away from it.
    const isChanging = !spot && driven > 0 && kerbDrift === 0;
    const aside = isChanging ? (this.side * (lateral - track.lateral)) / driven : 0;
    track.veer = approach(track.veer, Math.atan(aside) / RADIANS, VEER_DEG * driven);
    track.lateral = lateral;
    track.hold = hold;
    this.keep(track, vehicle, drawn, road.headingAt(toMiddle, lateral) + track.veer);
    return track;
  }

  /** The corners between where the vehicle was drawn and where it is now, if there are any. */
  private pathTo(
    drawn: LatLng,
    track: Track,
    fromMiddle: number,
    toMiddle: number,
    lateral: number
  ): readonly Position[] {
    const stations = this.road.bendsBetween(fromMiddle, toMiddle);
    if (stations.length === 0) return STRAIGHT;
    // Between two stations there is a way, so this does not divide by 0.
    const way = toMiddle - fromMiddle;
    const via = stations.map((middle) => {
      const t = (middle - fromMiddle) / way;
      return this.road.pointAt(middle, track.lateral + (lateral - track.lateral) * t);
    });
    return simplifyPath(track.drawn, via, drawn);
  }

  /** Sideways metres per metre driven for a vehicle in a lane on its way to `target`. */
  private driftTo(
    target: number,
    track: Track,
    vehicle: Vehicle,
    driven: number,
    simMs: number
  ): number {
    const aside = Math.abs(target - track.lateral);
    if (aside <= DRIFT * driven) return DRIFT;
    const room = this.options.roomBeside(vehicle, target < track.lateral) + driven;
    const most = Math.min(MAX_DRIFT, (MAX_DRIFT_SPEED * simMs) / 1000 / driven);
    return Math.max(DRIFT, Math.min(most, aside / Math.max(room, 0.1)));
  }

  /** Where the vehicle is drawn now, for whoever asks between two updates. */
  offsetOf(vehicle: Vehicle): LaneOffset {
    const track = this.tracks.get(vehicle.id);
    const isCurrent =
      track?.passed.length === 0 &&
      track.edges[track.edges.length - 1] === vehicle.currentEdge &&
      track.progress === vehicle.progress;
    return (isCurrent ? track : this.locate(vehicle)).offset;
  }

  /** The vehicle was put somewhere else, or is gone. */
  forget(vehicleId: string): void {
    const track = this.tracks.get(vehicleId);
    if (track) this.leaveSpot(track);
    this.tracks.delete(vehicleId);
  }

  reset(): void {
    this.tracks.clear();
    this.ground.clear();
  }

  private get side(): number {
    return this.options.driveSide() === "right" ? 1 : -1;
  }

  private place(vehicle: Vehicle): LaneUpdate {
    this.forget(vehicle.id);
    const track = this.locate(vehicle);
    this.tracks.set(vehicle.id, track);
    if (this.options.laneOf(vehicle) === null) this.standHere(track, vehicle);
    return track;
  }

  /** A vehicle of which nothing is known but where it is. */
  private locate(vehicle: Vehicle): Track {
    const edges = [vehicle.currentEdge];
    const lengths = [lengthOf(vehicle.currentEdge)];
    const road = this.roadAround(vehicle, edges, lengths);
    const lane = this.options.laneOf(vehicle);
    const hasDestination = this.options.hasDestination(vehicle);
    const lateral = lateralOf(vehicle, lane, hasDestination && road.left < PULL_OVER_M);
    // One that has yet to set off stands where it was put, which need not be for a stop line.
    const isWaiting = lane === null && vehicle.dwellUntil === undefined;
    const hold = isWaiting ? 0 : this.holdAt(road.at, hasDestination);
    const middle = road.at - VEHICLE_LENGTH_M[vehicle.type] / 2 - hold;
    const track: Track = {
      edges,
      lengths,
      passed: [],
      progress: 0,
      lateral,
      veer: 0,
      hold,
      offset: [0, 0, 0],
      path: STRAIGHT,
      drawn: [0, 0],
    };
    this.keep(track, vehicle, road.pointAt(middle, lateral), road.headingAt(middle, lateral));
    return track;
  }

  // ─── Spots at the kerb ────────────────────────────────────────────

  /** The spot of a vehicle that stands at the kerb or is about to. */
  private spotOf(
    track: Track,
    vehicle: Vehicle,
    lane: number | null,
    hasDestination: boolean,
    driven: number
  ): Spot | undefined {
    const arrives = hasDestination && this.road.left < MAX_SHORT_M;
    if (lane !== null && !arrives) this.leaveSpot(track);
    else if (!track.spot) {
      // One that did not get here by driving pulls over where it is.
      const isStopping = arrives || (vehicle.dwellUntil !== undefined && driven > 0);
      if (isStopping) this.findSpot(track, vehicle, hasDestination, driven);
      else this.standHere(track, vehicle);
    }
    return track.spot;
  }

  /** Keeps the first free spot at the kerb for a vehicle, from its destination back. */
  private findSpot(track: Track, vehicle: Vehicle, hasDestination: boolean, driven: number): void {
    const { road } = this;
    const { left } = road;
    const end = road.at + left;
    const half = VEHICLE_LENGTH_M[vehicle.type] / 2;
    const atEnd = this.holdAt(end, hasDestination);
    const lateral = roadShapeOf(road.edges[road.count - 1]).widthMeters / 2 + KERB_M;
    // It cannot be drawn further back than it can fall behind on the way that is left.
    const most = Math.min(atEnd + MAX_SHORT_M, track.hold + MAX_HOLD_RATE * (left + driven));
    for (let hold = atEnd; hold <= Math.max(atEnd, most); hold += SPOT_STEP_M) {
      const middle = end - half - hold;
      if (road.hasJunctionWithin(half + MOUTH_M, middle)) continue;
      const box = this.ground.boxAt(
        road.pointAt(middle, lateral),
        road.headingAt(middle, lateral),
        vehicle.type
      );
      if (!this.ground.isFree(box)) continue;
      this.ground.occupy(box);
      track.spot = { box, hold };
      return;
    }
  }

  /** Takes up the ground where the vehicle is drawn now. */
  private standHere(track: Track, vehicle: Vehicle): void {
    const heading = vehicle.bearing + track.offset[2];
    const box = this.ground.boxAt(track.drawn, heading, vehicle.type);
    this.ground.occupy(box);
    track.spot = { box, hold: track.hold };
  }

  private leaveSpot(track: Track): void {
    if (track.spot) this.ground.release(track.spot.box);
    track.spot = undefined;
  }

  // ─── The line a vehicle drives ────────────────────────────────────

  private keep(track: Track, vehicle: Vehicle, drawn: LatLng, heading: number): void {
    const { current, start, at, kx } = this.road;
    let first = current;
    while (first > 0 && at - start[first] < BEHIND_M) first--;
    if (first > 0) {
      track.edges.splice(0, first);
      track.lengths.splice(0, first);
    }
    track.passed.length = 0;
    track.progress = vehicle.progress;
    track.drawn = drawn;
    const [lat, lng] = vehicle.position;
    const east = round((drawn[1] - lng) * kx);
    const north = round((drawn[0] - lat) * METERS_PER_DEGREE);
    const turn = Math.round(turnBetween(vehicle.bearing, heading));
    const { offset } = track;
    // A new one only when it differs: whoever was told the last one may still hold it.
    if (offset[0] !== east || offset[1] !== north || offset[2] !== turn) {
      track.offset = [east, north, turn];
    }
  }

  /** The road behind the vehicle, the one it is on and what is decided of the road ahead. */
  private roadAround(vehicle: Vehicle, edges: Edge[], lengths: number[]): Road {
    const { road } = this;
    road.begin(vehicle, edges, lengths, this.side);
    if (road.isShort) this.options.edgesAhead(vehicle, this.takeAhead);
    return road;
  }

  /**
   * How far a vehicle `at` a place on the road is drawn behind it. Junctions are
   * points to the simulation, so a stop line is in the middle of the road that is
   * crossed.
   */
  private holdAt(at: number, hasDestination: boolean): number {
    const { edges, end, count } = this.road;
    let hold = 0;
    for (let i = 0; i < count; i++) {
      const toLine = end[i] - at;
      const share = toLine >= 0 ? 1 - toLine / HOLD_BEFORE_M : 1 + toLine / HOLD_AFTER_M;
      if (share <= 0) continue;
      const isEnd = i === count - 1 && hasDestination;
      if (edges[i].control === undefined && !isEnd) continue;
      hold = Math.max(hold, share * this.holdBefore(edges[i]));
    }
    return hold;
  }

  /** Room the roads crossing at the end of an edge take up on it. */
  private holdBefore(edge: Edge): number {
    let hold = this.holds.get(edge);
    if (hold === undefined) {
      hold = 0;
      for (const other of edge.end.connections) {
        const across = Math.abs(Math.sin((other.bearing - edge.bearing) * RADIANS));
        if (across < 0.5) continue;
        hold = Math.max(hold, roadShapeOf(other).widthMeters / 2 + HOLD_GAP_M);
      }
      hold = Math.min(hold, MAX_HOLD_M);
      this.holds.set(edge, hold);
    }
    return hold;
  }
}

/**
 * Adds the edges driven since the last update to the road behind a vehicle. False
 * if they do not lead to where it is now.
 */
function addDriven(track: Track, { currentEdge, progress }: Vehicle): boolean {
  const { edges, passed, lengths } = track;
  const last = edges[edges.length - 1];
  let count = passed.length;
  // At the end of its way a vehicle stays on the edge it has completed.
  if (count > 0 && progress >= 1 && passed[count - 1].id === currentEdge.id) count--;
  if (count === 0) {
    if (last === currentEdge || last.id === currentEdge.id) return true;
    // Set off on a new route: that begins where it stood.
    if (!leadsOnto(last, currentEdge) || lengthOf(last) >= NEXT_ROUTE_M) return false;
  } else {
    if (passed[0].id !== last.id) return false;
    for (let i = 1; i < count; i++) if (!leadsOnto(passed[i - 1], passed[i])) return false;
    if (!leadsOnto(passed[count - 1], currentEdge)) return false;
  }
  for (let i = 1; i < count; i++) {
    edges.push(passed[i]);
    lengths.push(lengthOf(passed[i]));
  }
  edges.push(currentEdge);
  lengths.push(lengthOf(currentEdge));
  return true;
}

function leadsOnto(edge: Edge, next: Edge): boolean {
  return edge.end === next.start || edge.end.id === next.start.id;
}

/**
 * The middle of the vehicle's lane, or its place at the kerb, m to the driving
 * side of the middle of the road.
 */
function lateralOf({ currentEdge }: Vehicle, lane: number | null, arrives: boolean): number {
  const { widthMeters, lanes } = roadShapeOf(currentEdge);
  if (lane === null || arrives) return widthMeters / 2 + KERB_M;
  return laneMiddleMeters({ widthMeters, lanes, isOneWay: currentEdge.oneway }, lane);
}

/** Moves `from` towards `to` by at most `step`. */
function approach(from: number, to: number, step: number): number {
  return from + Math.max(-step, Math.min(step, to - from));
}

function round(meters: number): number {
  return Math.round(meters * 10) / 10;
}

/** The way from one heading to another, shortest side round, in degrees. */
function turnBetween(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/**
 * The road a vehicle comes from and goes to, as one line with its corners rounded:
 * what it is at a point is the mean of the {@link ROUNDING_M} before and after.
 * That also turns the two lines of a lane before and after a corner, which cross
 * or leave a gap, into one.
 *
 * One object serves all vehicles, tens of thousands per tick, so its arrays are
 * written over and only the first {@link count} entries count. Where an edge lies
 * is worked out when a point on it is asked for, which is only near the vehicle.
 */
class Road {
  readonly edges: Edge[] = [];
  /** Where each edge starts and ends, m from the start of the first. */
  readonly start: number[] = [];
  readonly end: number[] = [];
  count = 0;
  /** Index of the edge the vehicle is on, and where on the road that is, m. */
  current = 0;
  at = 0;
  /** Metres per degree of longitude. */
  kx = 0;

  private origin: Position = [0, 0];
  /** 1 if distances to the side are to the right, -1 if to the left. */
  private side = 1;
  /** The first and the last edge that are longer than nothing; -1 without one. */
  private first = -1;
  private last = -1;
  /** Whether the next four are known for an edge: its start, m from the vehicle, and a unit vector. */
  private readonly isPlaced: boolean[] = [];
  private readonly x: number[] = [];
  private readonly y: number[] = [];
  private readonly dx: number[] = [];
  private readonly dy: number[] = [];
  /** What {@link locate} found. */
  private lat = 0;
  private lng = 0;

  /** Starts over with the edges up to the one the vehicle is on. */
  begin({ position, progress }: Vehicle, edges: Edge[], lengths: number[], side: number): void {
    this.count = 0;
    this.first = -1;
    this.last = -1;
    for (let i = 0; i < edges.length; i++) this.add(edges[i], lengths[i]);
    this.current = this.count - 1;
    this.at = this.start[this.current] + progress * lengths[this.current];
    this.origin = position;
    this.side = side;
    this.kx = METERS_PER_DEGREE * Math.cos(position[0] * RADIANS);
  }

  /** Whether more of the road ahead has to be known. */
  get isShort(): boolean {
    return this.left < AHEAD_M && this.count - 1 - this.current < MAX_EDGES_AHEAD;
  }

  /** Road from the vehicle to the end of what is known, m. */
  get left(): number {
    return this.end[this.count - 1] - this.at;
  }

  /** Adds an edge ahead if it follows on the last one. Returns whether to go on with the next. */
  goOn(edge: Edge): boolean {
    if (!leadsOnto(this.edges[this.count - 1], edge)) return false;
    this.add(edge, lengthOf(edge));
    return this.isShort;
  }

  private add(edge: Edge, length: number): void {
    const i = this.count++;
    const start = i === 0 ? 0 : this.end[i - 1];
    this.edges[i] = edge;
    this.start[i] = start;
    this.end[i] = start + length;
    this.isPlaced[i] = false;
    if (length === 0) return;
    if (this.first < 0) this.first = i;
    this.last = i;
  }

  /** Whether a junction, other than the start of the road, is less than `meters` from a point. */
  hasJunctionWithin(meters: number, at: number): boolean {
    for (let i = 1; i < this.count; i++) {
      if (Math.abs(at - this.start[i]) >= meters) continue;
      const { degree, connections } = this.edges[i].start;
      if ((degree ?? connections.length) > 2) return true;
    }
    return false;
  }

  /** Points that show how the line bends between two others. */
  bendsBetween(from: number, to: number): number[] {
    const { edges, start, count } = this;
    const stations: number[] = [];
    for (let i = 1; i < count; i++) {
      if (start[i] + ROUNDING_M <= from) continue;
      if (start[i] - ROUNDING_M >= to) break;
      if (Math.abs(turnBetween(edges[i - 1].bearing, edges[i].bearing)) < BEND_DEG) continue;
      for (let k = -1; k <= 1; k += 0.5) {
        const station = start[i] + k * ROUNDING_M;
        if (station > from && station < to) stations.push(station);
      }
    }
    if (stations.length > 1) stations.sort((a, b) => a - b);
    if (stations.length <= MAX_STATIONS) return stations;
    const every = Math.ceil(stations.length / MAX_STATIONS);
    return stations.filter((_, i) => i % every === 0);
  }

  /** The point `lateral` metres to the side of the line at `middle`. */
  pointAt(middle: number, lateral: number): LatLng {
    this.locate(middle, lateral);
    return [this.lat, this.lng];
  }

  /** Compass heading of that line. */
  headingAt(middle: number, lateral: number): number {
    this.locate(middle - 0.1, lateral);
    const { lat, lng } = this;
    this.locate(middle + 0.1, lateral);
    const east = (this.lng - lng) * this.kx;
    const north = (this.lat - lat) * METERS_PER_DEGREE;
    if (Math.hypot(east, north) > 0.02) return Math.atan2(east, north) / RADIANS;
    if (this.first < 0) return 0;
    let i = this.first;
    while (i < this.last && (this.end[i] < middle || this.end[i] === this.start[i])) i++;
    // Past the end of the road, the way it began.
    if (this.end[i] < middle) i = this.first;
    this.placeEdge(i);
    return Math.atan2(this.dx[i], this.dy[i]) / RADIANS;
  }

  /** Leaves the point {@link pointAt} returns in {@link lat} and {@link lng}. */
  private locate(middle: number, lateral: number): void {
    const { x, y, dx, dy, start, end, origin, last } = this;
    const aside = lateral * this.side;
    let east = 0;
    let north = 0;
    // The edge the window starts on; most of a long road lies before it.
    let from = 0;
    for (let to = last; from < to; ) {
      const half = (from + to) >> 1;
      if (end[half] <= middle - ROUNDING_M) from = half + 1;
      else to = half;
    }
    for (let i = Math.max(from, this.first); i <= last; i++) {
      if (end[i] === start[i]) continue;
      // Beyond both ends the road goes on straight.
      const lo = i === this.first ? middle - ROUNDING_M : Math.max(middle - ROUNDING_M, start[i]);
      const hi = i === last ? middle + ROUNDING_M : Math.min(middle + ROUNDING_M, end[i]);
      if (i > from && hi <= lo) break;
      if (!this.isPlaced[i]) this.placeEdge(i);
      const along = (lo + hi) / 2 - start[i];
      east += (x[i] + dx[i] * along + dy[i] * aside) * (hi - lo);
      north += (y[i] + dy[i] * along - dx[i] * aside) * (hi - lo);
    }
    const span = 2 * ROUNDING_M;
    this.lat = origin[0] + north / span / METERS_PER_DEGREE;
    this.lng = origin[1] + east / span / this.kx;
  }

  private placeEdge(i: number): void {
    const { start, end } = this.edges[i];
    const [lat0, lng0] = start.coordinates;
    const [lat1, lng1] = end.coordinates;
    const dx = (lng1 - lng0) * this.kx;
    const dy = (lat1 - lat0) * METERS_PER_DEGREE;
    const length = Math.hypot(dx, dy);
    this.x[i] = (lng0 - this.origin[1]) * this.kx;
    this.y[i] = (lat0 - this.origin[0]) * METERS_PER_DEGREE;
    this.dx[i] = dx / length;
    this.dy[i] = dy / length;
    this.isPlaced[i] = true;
  }
}
