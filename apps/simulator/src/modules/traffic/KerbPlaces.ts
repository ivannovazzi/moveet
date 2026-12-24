import { VEHICLE_LENGTH_M } from "@moveet/shared-types";
import type { Edge, Node, Vehicle, VehicleType } from "../../types";
import type { DriveSide } from "../pathfinding/turns";
import { Ground, type Box } from "./Ground";
import { KERB_M, roadShapeOf } from "./TrafficFlow";

/** Kept free on both sides of a junction, m. */
const JUNCTION_M = 6;
/** Road kept free before the end of an edge where it only bends, m. */
const END_M = 0.5;
/** Distance between two spots that are tried, m. */
const STEP_M = 1;
/** Roads that differ by less than this lead the same way, degrees. */
const SAME_WAY_DEG = 60;
/** Vehicles stand no further than this from where they are to start, m. */
const MAX_AWAY_M = 5000;

export interface KerbPlace {
  edge: Edge;
  progress: number;
}

/** Roads of the network, as far as the search for a place goes. */
export interface KerbNetwork {
  readonly driveSide: DriveSide;
  getRoadsToStartOn(node: Node): Edge[];
}

/** A road on the way outward from a start, and how far along it the search is. */
interface Stretch {
  edge: Edge;
  /** From the start to where the edge begins, m. */
  away: number;
  /** Kerb before the edge that a vehicle on it may reach back over, m. */
  behind: number;
  /** Where on the edge the next front bumper is tried, m. */
  front: number;
}

/** The search for places around one start, for vehicles of one length. */
interface Search {
  length: number;
  heading?: number;
  /** Stretches still to be looked at, the nearest last. */
  open: Stretch[];
  seen: Set<Edge>;
}

const lengthOf = (edge: Edge): number => edge.distance * 1000;

/**
 * Finds vehicles that enter the map a place at the kerb.
 *
 * Any number may be told to start at one point. They line up along the roads
 * from there outward, none on top of another. The outcome only depends on the
 * order they come in.
 */
export class KerbPlaces {
  private readonly ground = new Ground();
  /** By vehicle: the ground it takes up. */
  private readonly boxes = new Map<string, Box>();
  private readonly searches = new Map<string, Search>();

  constructor(private readonly network: KerbNetwork) {}

  /** Starts over, with only `standing` in the way. */
  reset(standing: Iterable<Vehicle> = []): void {
    this.ground.clear();
    this.boxes.clear();
    this.searches.clear();
    for (const { id, currentEdge, progress, type } of standing) {
      this.occupy(id, this.boxAt(currentEdge, progress * lengthOf(currentEdge), type));
    }
  }

  /**
   * The start of `from` as long as nobody stands there, or else the free place
   * nearest to it, on that road if it has one. With a `heading`, on a road that
   * leads more or less that way. A place the vehicle had before is given up.
   */
  take(id: string, from: Edge, type: VehicleType, heading?: number): KerbPlace {
    const before = this.boxes.get(id);
    if (before) this.ground.release(before);
    this.boxes.delete(id);
    const atStart = this.boxAt(from, 0, type);
    if (this.ground.isFree(atStart)) {
      this.occupy(id, atStart);
      return { edge: from, progress: 0 };
    }
    const key = `${from.id}|${heading ?? ""}|${type}`;
    let search = this.searches.get(key);
    if (!search) {
      search = this.searchFrom(from, VEHICLE_LENGTH_M[type], heading);
      this.searches.set(key, search);
    }
    for (let stretch = search.open.pop(); stretch; stretch = search.open.pop()) {
      const { edge, front } = stretch;
      if (front > lastOn(edge)) {
        this.goOn(search, stretch);
        continue;
      }
      insert(search.open, { ...stretch, front: front + STEP_M });
      const box = this.boxAt(edge, front, type);
      if (!this.ground.isFree(box)) continue;
      this.occupy(id, box);
      return { edge, progress: front / lengthOf(edge) };
    }
    return { edge: from, progress: 0 };
  }

  private occupy(id: string, box: Box): void {
    this.ground.occupy(box);
    this.boxes.set(id, box);
  }

  // ─── Roads ────────────────────────────────────────────────────────

  private searchFrom(from: Edge, length: number, heading?: number): Search {
    const search: Search = { length, heading, open: [], seen: new Set() };
    const roads = this.network.getRoadsToStartOn(from.start).filter((edge) => edge !== from);
    const behind = isJunction(from.start) ? -JUNCTION_M : 0;
    this.enter(search, from, 0, behind, true);
    for (const edge of roads) this.enter(search, edge, 0, behind);
    return search;
  }

  private enter(search: Search, edge: Edge, away: number, behind: number, isStart = false): void {
    if (search.seen.has(edge) || away > MAX_AWAY_M) return;
    search.seen.add(edge);
    const { heading, length } = search;
    const leadsThere =
      isStart || heading === undefined || angleBetween(edge.bearing, heading) <= SAME_WAY_DEG;
    const front = leadsThere ? Math.max(length - behind, STEP_M) : Infinity;
    insert(search.open, { edge, away, behind, front });
  }

  /** From the end of a stretch onto the roads after it. */
  private goOn(search: Search, { edge, away, behind }: Stretch): void {
    for (const onward of this.network.getRoadsToStartOn(edge.end)) {
      let room = 0;
      if (isJunction(edge.end)) room = -JUNCTION_M;
      else if (onward.end !== edge.start) room = behind + lengthOf(edge);
      this.enter(search, onward, away + lengthOf(edge), room);
    }
  }

  /** A vehicle at the kerb with its front bumper `front` metres into the edge. */
  private boxAt(edge: Edge, front: number, type: VehicleType): Box {
    const aside = roadShapeOf(edge).widthMeters / 2 + KERB_M;
    return this.ground.boxAt(
      edge.start.coordinates,
      edge.bearing,
      type,
      front - VEHICLE_LENGTH_M[type] / 2,
      this.network.driveSide === "right" ? aside : -aside
    );
  }
}

/** The last place for a front bumper on an edge, m. */
function lastOn(edge: Edge): number {
  return lengthOf(edge) - (isJunction(edge.end) ? JUNCTION_M : END_M);
}

/** How far from the start the search on a stretch is: at its end if there is nothing on it. */
function distanceOf({ edge, away, front }: Stretch): number {
  return away + Math.min(front, lengthOf(edge));
}

/** Whether more than two roads meet. */
function isJunction({ degree, connections }: Node): boolean {
  return (degree ?? connections.length) > 2;
}

function angleBetween(a: number, b: number): number {
  return Math.abs(((((a - b) % 360) + 540) % 360) - 180);
}

/** Keeps `open` sorted, the nearest last; of two as near the first one put in. */
function insert(open: Stretch[], stretch: Stretch): void {
  const distance = distanceOf(stretch);
  let lo = 0;
  let hi = open.length;
  while (lo < hi) {
    const middle = (lo + hi) >> 1;
    if (distanceOf(open[middle]) > distance) lo = middle + 1;
    else hi = middle;
  }
  open.splice(lo, 0, stretch);
}
