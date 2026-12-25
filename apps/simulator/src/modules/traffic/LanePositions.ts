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
  /** The `k`-th edge the vehicle takes after the one it is on, if that is decided. */
  edgeAhead: (vehicle: Vehicle, k: number) => Edge | undefined;
  /**
   * How far the vehicle can drive until it is next to one in another lane, on the
   * side of the kerb or on the other one.
   */
  roomBeside: (vehicle: Vehicle, atKerbSide: boolean) => number;
  /** Whether the vehicle's way ends with the last edge ahead. */
  hasDestination: (vehicle: Vehicle) => boolean;
}

/** Where a vehicle is drawn, and what led there. */
interface Track {
  /** The road behind and under the vehicle, in driving order. */
  edges: Edge[];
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

/** What {@link LanePositions.update} tells about a vehicle. */
export interface LaneUpdate {
  offset: LaneOffset;
  /** Points on the way since the last update that a straight line would cut. */
  path: Position[];
}

/** A chain of edges with the distance at which each one starts. */
interface Chain {
  edges: Edge[];
  start: number[];
  /** Index of the edge the vehicle is on. */
  current: number;
  /** Where that is, from the start of the chain. */
  at: number;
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
    const newEdges = track && edgesDriven(track, vehicle);
    if (!newEdges) return this.place(vehicle);
    const stands = newEdges.length === 0 && vehicle.progress === track.progress;
    // Only a vehicle that pulls over moves without driving.
    if (stands && this.options.laneOf(vehicle) !== null) return { offset: track.offset, path: [] };

    const last = track.edges.length - 1;
    const edges = [...track.edges, ...newEdges];
    const before = track.progress * lengthOf(track.edges[last]);
    const chain = this.chainOf(vehicle, edges);
    const from = chain.start[last] + before;
    const driven = Math.max(0, chain.at - from);
    const half = VEHICLE_LENGTH_M[vehicle.type] / 2;

    const target = this.lateralOf(vehicle, chain);
    const kerbDrift = this.options.laneOf(vehicle) === null ? (PULL_OVER_SPEED * simMs) / 1000 : 0;
    const drift = this.driftTo(target, track, vehicle, driven, simMs);
    const lateral = approach(track.lateral, target, drift * driven + kerbDrift);
    const spot = this.spotOf(track, vehicle, chain, driven);
    let hold: number;
    if (spot) {
      const rate = (spot.hold - track.hold) / Math.max(0.1, roadLeft(chain) + driven);
      hold = approach(track.hold, spot.hold, Math.max(HOLD_RATE, rate) * driven);
    } else {
      hold = approach(track.hold, this.holdAt(vehicle, chain), HOLD_RATE * driven);
    }

    const fromMiddle = from - half - track.hold;
    const toMiddle = chain.at - half - hold;
    const line = new RoadLine(chain, vehicle.position, this.side);
    const sideways = (middle: number) => {
      const way = toMiddle - fromMiddle;
      const t = way > 0 ? (middle - fromMiddle) / way : 1;
      return track.lateral + (lateral - track.lateral) * t;
    };
    const via = stationsBetween(chain, fromMiddle, toMiddle).map((middle) =>
      line.at(middle, sideways(middle))
    );
    const end = line.at(toMiddle, lateral);
    const path = via.length > 0 ? simplifyPath(track.drawn, via, end) : [];

    // At the kerb a vehicle stands along the road, so there is no pointing away from it.
    const isChanging = !spot && driven > 0 && kerbDrift === 0;
    const aside = isChanging ? (this.side * (lateral - track.lateral)) / driven : 0;
    track.veer = approach(track.veer, Math.atan(aside) / RADIANS, VEER_DEG * driven);
    track.lateral = lateral;
    track.hold = hold;
    this.keep(track, vehicle, chain, end, line.headingAt(toMiddle, lateral) + track.veer);
    return { offset: track.offset, path };
  }

  /** Sideways metres per metre driven for a vehicle on its way to `target`. */
  private driftTo(
    target: number,
    track: Track,
    vehicle: Vehicle,
    driven: number,
    simMs: number
  ): number {
    const aside = Math.abs(target - track.lateral);
    if (aside <= DRIFT * driven || this.options.laneOf(vehicle) === null) return DRIFT;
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
    return { offset: track.offset, path: [] };
  }

  /** A vehicle of which nothing is known but where it is. */
  private locate(vehicle: Vehicle): Track {
    const chain = this.chainOf(vehicle, [vehicle.currentEdge]);
    const lateral = this.lateralOf(vehicle, chain);
    // One that has yet to set off stands where it was put, which need not be for a stop line.
    const isWaiting = this.options.laneOf(vehicle) === null && vehicle.dwellUntil === undefined;
    const hold = isWaiting ? 0 : this.holdAt(vehicle, chain);
    const middle = chain.at - VEHICLE_LENGTH_M[vehicle.type] / 2 - hold;
    const line = new RoadLine(chain, vehicle.position, this.side);
    const track: Track = {
      edges: [],
      passed: [],
      progress: 0,
      lateral,
      veer: 0,
      hold,
      offset: [0, 0, 0],
      drawn: [0, 0],
    };
    this.keep(track, vehicle, chain, line.at(middle, lateral), line.headingAt(middle, lateral));
    return track;
  }

  // ─── Spots at the kerb ────────────────────────────────────────────

  /** The spot of a vehicle that stands at the kerb or is about to. */
  private spotOf(track: Track, vehicle: Vehicle, chain: Chain, driven: number): Spot | undefined {
    const isOffRoad = this.options.laneOf(vehicle) === null;
    const arrives = this.options.hasDestination(vehicle) && roadLeft(chain) < MAX_SHORT_M;
    if (!isOffRoad && !arrives) this.leaveSpot(track);
    else if (!track.spot) {
      // One that did not get here by driving pulls over where it is.
      const isStopping = arrives || (vehicle.dwellUntil !== undefined && driven > 0);
      if (isStopping) this.findSpot(track, vehicle, chain, driven);
      else this.standHere(track, vehicle);
    }
    return track.spot;
  }

  /** Keeps the first free spot at the kerb for a vehicle, from its destination back. */
  private findSpot(track: Track, vehicle: Vehicle, chain: Chain, driven: number): void {
    const last = chain.edges.length - 1;
    const left = roadLeft(chain);
    const end = chain.at + left;
    const half = VEHICLE_LENGTH_M[vehicle.type] / 2;
    const atEnd = this.holdAt(vehicle, { ...chain, at: end });
    const lateral = roadShapeOf(chain.edges[last]).widthMeters / 2 + KERB_M;
    const line = new RoadLine(chain, vehicle.position, this.side);
    // It cannot be drawn further back than it can fall behind on the way that is left.
    const most = Math.min(atEnd + MAX_SHORT_M, track.hold + MAX_HOLD_RATE * (left + driven));
    for (let hold = atEnd; hold <= Math.max(atEnd, most); hold += SPOT_STEP_M) {
      const middle = end - half - hold;
      const isInMouth = chain.edges.some(
        ({ start }, i) =>
          i > 0 &&
          (start.degree ?? start.connections.length) > 2 &&
          Math.abs(middle - chain.start[i]) < half + MOUTH_M
      );
      if (isInMouth) continue;
      const box = this.ground.boxAt(
        line.at(middle, lateral),
        line.headingAt(middle, lateral),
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

  private keep(track: Track, vehicle: Vehicle, chain: Chain, drawn: LatLng, heading: number): void {
    const { current, start, at } = chain;
    let first = current;
    while (first > 0 && at - start[first] < BEHIND_M) first--;
    track.edges = chain.edges.slice(first, current + 1);
    track.passed.length = 0;
    track.progress = vehicle.progress;
    track.drawn = drawn;
    const [lat, lng] = vehicle.position;
    const kx = METERS_PER_DEGREE * Math.cos(lat * RADIANS);
    track.offset = [
      round((drawn[1] - lng) * kx),
      round((drawn[0] - lat) * METERS_PER_DEGREE),
      Math.round(turnBetween(vehicle.bearing, heading)),
    ];
  }

  /** The road behind the vehicle, the one it is on and what is decided of the road ahead. */
  private chainOf(vehicle: Vehicle, known: Edge[]): Chain {
    const edges = [...known];
    const current = edges.length - 1;
    const start = [0];
    for (let i = 0; i < current; i++) start.push(start[i] + lengthOf(edges[i]));
    const at = start[current] + vehicle.progress * lengthOf(edges[current]);
    let end = start[current] + lengthOf(edges[current]);
    for (let k = 0; end - at < AHEAD_M && k < MAX_EDGES_AHEAD; k++) {
      const next = this.options.edgeAhead(vehicle, k);
      if (next?.start.id !== edges[edges.length - 1].end.id) break;
      edges.push(next);
      start.push(end);
      end += lengthOf(next);
    }
    return { edges, start, current, at };
  }

  /** The middle of the vehicle's lane, m to the driving side of the middle of the road. */
  private lateralOf(vehicle: Vehicle, chain: Chain): number {
    const { currentEdge: edge } = vehicle;
    const { widthMeters, lanes } = roadShapeOf(edge);
    const lane = this.options.laneOf(vehicle);
    const arrives = roadLeft(chain) < PULL_OVER_M && this.options.hasDestination(vehicle);
    if (lane === null || arrives) return widthMeters / 2 + KERB_M;
    return laneMiddleMeters({ widthMeters, lanes, isOneWay: edge.oneway }, lane);
  }

  /**
   * How far a vehicle is drawn behind where it is. Junctions are points to the
   * simulation, so a stop line is in the middle of the road that is crossed.
   */
  private holdAt(vehicle: Vehicle, { edges, start, at }: Chain): number {
    let hold = 0;
    for (let i = 0; i < edges.length; i++) {
      const isEnd = i === edges.length - 1 && this.options.hasDestination(vehicle);
      if (edges[i].control === undefined && !isEnd) continue;
      const toLine = start[i] + lengthOf(edges[i]) - at;
      const share = toLine >= 0 ? 1 - toLine / HOLD_BEFORE_M : 1 + toLine / HOLD_AFTER_M;
      if (share > 0) hold = Math.max(hold, share * this.holdBefore(edges[i]));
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

/** The edges driven since the last update, if they lead to where the vehicle is now. */
function edgesDriven({ edges, passed }: Track, { currentEdge, progress }: Vehicle): Edge[] | null {
  const last = edges[edges.length - 1];
  const driven = [...passed];
  // At the end of its way a vehicle stays on the edge it has completed.
  if (progress >= 1 && driven[driven.length - 1]?.id === currentEdge.id) driven.pop();
  if (driven.length === 0) {
    if (last.id === currentEdge.id) return [];
    // Set off on a new route: that begins where it stood.
    if (last.end.id !== currentEdge.start.id) return null;
    return lengthOf(last) < NEXT_ROUTE_M ? [currentEdge] : null;
  }
  if (driven[0].id !== last.id) return null;
  driven.push(currentEdge);
  for (let i = 1; i < driven.length; i++) {
    if (driven[i - 1].end.id !== driven[i].start.id) return null;
  }
  return driven.slice(1);
}

/** Road from the vehicle to the end of what is known, m. */
function roadLeft({ edges, start, at }: Chain): number {
  const last = edges.length - 1;
  return start[last] + lengthOf(edges[last]) - at;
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

/** Where between two points on the chain the line bends. */
function stationsBetween({ edges, start }: Chain, from: number, to: number): number[] {
  const stations: number[] = [];
  for (let i = 1; i < edges.length; i++) {
    if (start[i] + ROUNDING_M <= from) continue;
    if (start[i] - ROUNDING_M >= to) break;
    if (Math.abs(turnBetween(edges[i - 1].bearing, edges[i].bearing)) < BEND_DEG) continue;
    for (let k = -1; k <= 1; k += 0.5) {
      const station = start[i] + k * ROUNDING_M;
      if (station > from && station < to) stations.push(station);
    }
  }
  stations.sort((a, b) => a - b);
  if (stations.length <= MAX_STATIONS) return stations;
  const every = Math.ceil(stations.length / MAX_STATIONS);
  return stations.filter((_, i) => i % every === 0);
}

/**
 * A line of edges with its corners rounded: what it is at a point is the mean of
 * the {@link ROUNDING_M} before and after. That also turns the two lines of a
 * lane before and after a corner, which cross or leave a gap, into one.
 */
class RoadLine {
  /** Metres per degree of longitude. */
  private readonly kx: number;
  private readonly x: number[] = [];
  private readonly y: number[] = [];
  /** Unit vector along each edge. */
  private readonly dx: number[] = [];
  private readonly dy: number[] = [];
  private readonly from: number[] = [];
  private readonly to: number[] = [];

  /** `side` is 1 if distances to the side are to the right, -1 if to the left. */
  constructor(
    { edges, start }: Chain,
    private readonly origin: Position,
    private readonly side: number
  ) {
    this.kx = METERS_PER_DEGREE * Math.cos(origin[0] * RADIANS);
    edges.forEach((edge, i) => {
      const [lat0, lng0] = edge.start.coordinates;
      const [lat1, lng1] = edge.end.coordinates;
      const dx = (lng1 - lng0) * this.kx;
      const dy = (lat1 - lat0) * METERS_PER_DEGREE;
      const length = Math.hypot(dx, dy);
      if (length === 0) return;
      this.x.push((lng0 - origin[1]) * this.kx);
      this.y.push((lat0 - origin[0]) * METERS_PER_DEGREE);
      this.dx.push(dx / length);
      this.dy.push(dy / length);
      this.from.push(start[i]);
      this.to.push(start[i] + lengthOf(edge));
    });
  }

  /** The point `lateral` metres to the side of the line at `middle`. */
  at(middle: number, lateral: number): LatLng {
    const { x, y, dx, dy, from, to, origin } = this;
    const aside = lateral * this.side;
    const last = x.length - 1;
    let east = 0;
    let north = 0;
    // The edge the window starts on; most of a long chain lies before it.
    let first = 0;
    for (let end = last; first < end; ) {
      const half = (first + end) >> 1;
      if (to[half] <= middle - ROUNDING_M) first = half + 1;
      else end = half;
    }
    for (let i = first; i <= last; i++) {
      // Beyond both ends the road goes on straight.
      const lo = i === 0 ? middle - ROUNDING_M : Math.max(middle - ROUNDING_M, from[i]);
      const hi = i === last ? middle + ROUNDING_M : Math.min(middle + ROUNDING_M, to[i]);
      if (i > first && hi <= lo) break;
      const along = (lo + hi) / 2 - from[i];
      east += (x[i] + dx[i] * along + dy[i] * aside) * (hi - lo);
      north += (y[i] + dy[i] * along - dx[i] * aside) * (hi - lo);
    }
    const span = 2 * ROUNDING_M;
    return [origin[0] + north / span / METERS_PER_DEGREE, origin[1] + east / span / this.kx];
  }

  /** Compass heading of that line. */
  headingAt(middle: number, lateral: number): number {
    const [lat0, lng0] = this.at(middle - 0.1, lateral);
    const [lat1, lng1] = this.at(middle + 0.1, lateral);
    const east = (lng1 - lng0) * this.kx;
    const north = (lat1 - lat0) * METERS_PER_DEGREE;
    if (Math.hypot(east, north) > 0.02) return Math.atan2(east, north) / RADIANS;
    const i = Math.max(
      0,
      this.to.findIndex((end) => middle <= end)
    );
    return Math.atan2(this.dx[i] ?? 0, this.dy[i] ?? 1) / RADIANS;
  }
}
