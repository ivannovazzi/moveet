import type {
  TrafficChanges,
  TrafficLevel,
  TrafficRoad,
  TrafficSnapshot,
} from "@moveet/shared-types";
import type { Edge, HighwayType, Position, Vehicle } from "../../types";
import { runSliced } from "../../utils/sliced";
import { getProfile } from "../../utils/vehicleProfiles";
import type { DriveSide } from "../pathfinding/turns";
import type { SimulationStep, SimulationSystem } from "../SimulationEngine";
import { cutIntoStretches, type RoadStretches, type StretchNetwork } from "./roadStretches";

/** The road network as the state of its roads needs it. */
export interface RoadStateNetwork extends StretchNetwork {
  readonly driveSide: DriveSide;
  readonly incidentVersion: number;
  incidentSpeedFactors(): ReadonlyMap<string, number>;
  getWeatherFactor(): number;
}

export interface RoadStateOptions {
  network: RoadStateNetwork;
  vehicles: () => Iterable<Vehicle>;
  /** Whether the vehicle is in traffic now and shows how its road runs. */
  isTelling: (vehicle: Vehicle) => boolean;
  /** Vehicles in the signal queue the vehicle stands in, itself included, or 0. */
  queueOf: (vehicle: Vehicle) => number;
  /** Speed factor of the traffic that is not simulated, by road class. */
  background: (highway: HighwayType) => number;
  /** Speed factor of the heat zones at a position. */
  heatZoneFactor: (position: Position) => number;
}

/** How long what was seen on a road counts: more than a signal cycle, s. */
const MEMORY_S = 120;
/** From this many vehicles on, what they do is what the road does. One alone says nothing. */
const TRUSTED_VEHICLES = 3;
/** Vehicle-seconds needed for the same. */
const TRUSTED_SECONDS = 15;
/** A signal queue shows on the road from this many vehicles on. One or two at a red light do not. */
const LONG_QUEUE = 5;
/** Once the road is slow, it stays so while there are this many now and then. */
const LASTING_QUEUE = 3;
/** Vehicles of a queue a stretch needs for the queue to cover it. */
const COVERING_VEHICLES = 3;
/** How much the neighbouring stretches of the same road count. */
const NEIGHBOUR_SHARE = 0.5;

/**
 * Share of the free-flow speed below which a road is slow, heavy and jammed:
 * the lower ends of the levels of service B, C and E of the Highway Capacity
 * Manual for urban streets.
 */
const LIMITS = [0.67, 0.5, 0.3] as const;
/** How far past a limit the speed must be before the road changes. */
const HYSTERESIS = 0.04;
/** How long a road must have been better before it shows: more than a signal cycle, s. */
const BETTER_FOR_S = 120;

const NOTHING = 0;
const FREE = 1;
const SLOW = 2;
/** Not a speed: an incident closes the road there. */
const CLOSED = 5;

/** A piece of road an incident closes. */
interface Closure {
  road: TrafficRoad;
  stretch: number;
  /** It is one of the pieces of its stretch, so readers know its numbers with other levels too. */
  isWhole: boolean;
}

/**
 * How each stretch of road runs compared with its free-flow speed.
 *
 * Every step, each vehicle in traffic adds the time it spent on its stretch,
 * and the time that would have taken at free flow. Both fade over a few minutes
 * and the neighbouring stretches count too, so the ratio is the speed of the
 * traffic there, smooth in time and along the road. Time spent waiting for a
 * signal or a sign is left out unless the wait is longer than a signal takes, or
 * the road would change with every red light.
 *
 * A long queue at a signal makes the stretches it covers slow, and no worse as
 * long as each green clears it. A road gets worse at once, but better only when
 * it has been so for longer than a signal cycle: queues come and go with the lights.
 *
 * Fewer than a handful of vehicles are not traffic. As they get fewer, the
 * stretch goes over to the speed the simulation would let a vehicle drive there:
 * the traffic that is not simulated, heat zones, weather and incidents. A main
 * road always shows its level, a small one only while it is slow or worse.
 *
 * What an incident closes is a piece of its own, on top of the stretch it lies in:
 * from the junction before the closure to the one after it, because nobody gets
 * through there. The rest of the stretch can still be driven.
 */
export class RoadState implements SimulationSystem {
  readonly name = "road-state";

  private active = false;
  private stretches: RoadStretches | null = null;
  /** The features {@link stretches} were cut from: another map has others. */
  private cutFrom: object | null = null;
  private cutting: Promise<void> | null = null;

  /** By stretch: seconds spent, seconds it would take at free flow, vehicles seen. */
  private spent = new Float64Array(0);
  private expected = new Float64Array(0);
  private seen = new Float64Array(0);
  /** 1 if a long queue covered the stretch since the last update. */
  private queued = new Uint8Array(0);
  /** For how many seconds a stretch has been better than its level. */
  private betterFor = new Float64Array(0);
  /** Speed factor without vehicles, apart from the background and the weather. */
  private zones = new Float32Array(0);
  private incidents = new Float32Array(0);
  /** What is closed, by {@link pieceKey}. Replaced as a whole. */
  private closures: ReadonlyMap<string, Closure> = new Map();
  private levels = new Uint8Array(0);

  private zonesStale = true;
  private incidentVersion = -1;
  private readonly lastStretch = new Map<string, number>();
  private secondsSinceUpdate = 0;
  private seq = 0;
  /** Readers have to start over: the roads or everything on them changed. */
  private restarted = false;
  private hidden = false;

  constructor(private readonly options: RoadStateOptions) {}

  /** Starts watching. Until then this costs nothing, as in a headless run. */
  activate(): void {
    this.active = true;
    void this.ready();
  }

  /** Forgets all traffic (the roster or the map was replaced). */
  reset(): void {
    this.lastStretch.clear();
    this.secondsSinceUpdate = 0;
    this.zonesStale = true;
    this.spent.fill(0);
    this.expected.fill(0);
    this.seen.fill(0);
    this.queued.fill(0);
    this.betterFor.fill(0);
    this.levels.fill(NOTHING);
    this.restarted = true;
    if (this.active) void this.ready();
  }

  /**
   * Hides the live traffic while the map shows something else, such as a replay.
   * What is known stays, and comes back with `false`.
   */
  hide(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.restarted = true;
  }

  /** The heat zones moved. */
  forgetHeatZones(): void {
    this.zonesStale = true;
  }

  /** Resolves once the current map has been cut into stretches. */
  async ready(): Promise<void> {
    while (!this.isCurrent()) {
      this.cutting ??= this.cut().finally(() => {
        this.cutting = null;
      });
      await this.cutting;
    }
  }

  private isCurrent(): boolean {
    return this.stretches !== null && this.cutFrom === this.options.network.getFeatures();
  }

  private async cut(): Promise<void> {
    const { network } = this.options;
    const features = network.getFeatures();
    const stretches = await runSliced(cutIntoStretches(network));
    this.stretches = stretches;
    this.cutFrom = features;
    this.spent = new Float64Array(stretches.count);
    this.expected = new Float64Array(stretches.count);
    this.seen = new Float64Array(stretches.count);
    this.queued = new Uint8Array(stretches.count);
    this.betterFor = new Float64Array(stretches.count);
    this.zones = new Float32Array(stretches.count).fill(1);
    this.incidents = new Float32Array(stretches.count).fill(1);
    this.levels = new Uint8Array(stretches.count);
    this.lastStretch.clear();
    this.zonesStale = true;
    this.incidentVersion = -1;
    this.closures = new Map();
    this.restarted = true;
  }

  // ─── Watching ───────────────────────────────────────────────────────

  afterVehicles({ dtMs }: SimulationStep): void {
    if (!this.active || !this.isCurrent()) return;
    const { ofEdge } = this.stretches as RoadStretches;
    const { network, isTelling, queueOf } = this.options;
    const dt = dtMs / 1000;
    this.secondsSinceUpdate += dt;
    /** Vehicles standing in long queues, by stretch. */
    const inQueues = new Map<number, number>();
    for (const vehicle of this.options.vehicles()) {
      const { id, currentEdge } = vehicle;
      const stretch = ofEdge[network.edgeIndexOf(currentEdge)] ?? -1;
      if (stretch < 0) continue;
      if (queueOf(vehicle) >= (this.levels[stretch] >= SLOW ? LASTING_QUEUE : LONG_QUEUE)) {
        inQueues.set(stretch, (inQueues.get(stretch) ?? 0) + 1);
      }
      if (!isTelling(vehicle)) continue;
      // One vehicle that stays keeps counting as one.
      if (this.lastStretch.get(id) !== stretch) {
        this.lastStretch.set(id, stretch);
        this.seen[stretch] += 1;
      } else {
        this.seen[stretch] += dt / MEMORY_S;
      }
      const free = Math.min(
        currentEdge.freeFlowSpeed ?? currentEdge.maxSpeed,
        getProfile(vehicle.type).maxSpeed
      );
      this.spent[stretch] += dt;
      this.expected[stretch] += dt * Math.min(1, vehicle.speed / free);
    }
    for (const [stretch, count] of inQueues) {
      if (count >= COVERING_VEHICLES) this.queued[stretch] = 1;
    }
  }

  // ─── Reading ────────────────────────────────────────────────────────

  /**
   * Brings every stretch up to date and returns those that changed, or null.
   * `seq` goes up by one each time, and by more when readers have to start over.
   */
  changes(): TrafficChanges | null {
    if (!this.isCurrent()) return null;
    if (this.restarted) {
      this.update();
      this.restarted = false;
      this.seq += 2;
      return { seq: this.seq, roads: [] };
    }
    if (this.hidden) return null;
    const changed = this.update();
    if (changed.length === 0) return null;
    this.seq++;
    return { seq: this.seq, roads: changed };
  }

  /** Every road that shows something, as of the last {@link changes}. */
  async getSnapshot(): Promise<TrafficSnapshot> {
    await this.ready();
    // Not `changes()`: that would keep the restart from the other readers.
    if (this.restarted) this.update();
    const { count, ways } = this.stretches as RoadStretches;
    const roads: TrafficRoad[] = [];
    for (let stretch = 0; stretch < count && !this.hidden; stretch++) {
      if (this.levels[stretch] !== NOTHING) roads.push(...this.roadsOf(stretch));
    }
    for (const { road, stretch, isWhole } of this.hidden ? [] : this.closures.values()) {
      if (!isWhole || this.levels[stretch] === NOTHING) roads.push(road);
    }
    return {
      seq: this.seq,
      ways,
      driveSide: this.options.network.driveSide,
      roads,
    };
  }

  private roadsOf(stretch: number): TrafficRoad[] {
    const level = this.levels[stretch] as TrafficLevel;
    return (this.stretches as RoadStretches).pieces[stretch].map(([way, from, to]) => [
      way,
      from,
      to,
      this.closures.has(pieceKey(way, from, to)) ? CLOSED : level,
    ]);
  }

  /** Brings everything up to date and returns the roads that changed. */
  private update(): TrafficRoad[] {
    const { count } = this.stretches as RoadStretches;
    const elapsed = this.secondsSinceUpdate;
    const closedBefore = this.closures;
    this.fade();
    this.refreshIncidents();
    this.refreshZones();
    const changed: number[] = [];
    for (let stretch = 0; stretch < count; stretch++) {
      const level = this.levelOf(stretch);
      if (level >= this.levels[stretch]) this.betterFor[stretch] = 0;
      if (level === this.levels[stretch]) continue;
      if (level < this.levels[stretch]) {
        this.betterFor[stretch] += elapsed;
        if (this.betterFor[stretch] < BETTER_FOR_S) continue;
        this.betterFor[stretch] = 0;
      }
      this.levels[stretch] = level;
      changed.push(stretch);
    }
    this.queued.fill(0);

    const roads = changed.flatMap((stretch) => this.roadsOf(stretch));
    if (this.closures === closedBefore) return roads;
    for (const [key, { road }] of this.closures) {
      if (!closedBefore.has(key)) roads.push(road);
    }
    for (const [key, { road, stretch, isWhole }] of closedBefore) {
      if (this.closures.has(key)) continue;
      const [way, from, to] = road;
      roads.push([way, from, to, (isWhole ? this.levels[stretch] : NOTHING) as TrafficLevel]);
    }
    return roads;
  }

  private levelOf(stretch: number): number {
    const { main } = this.stretches as RoadStretches;
    const now = this.levels[stretch];
    const isMain = main[stretch] === 1;
    const hasQueue = this.queued[stretch] === 1;
    if (
      !isMain &&
      now === NOTHING &&
      !hasQueue &&
      this.seen[stretch] < 1 &&
      this.incidents[stretch] === 1
    ) {
      return NOTHING;
    }
    const share = this.shareOf(stretch);
    let level = levelFor(share);
    if (now !== NOTHING && level !== now) {
      // Past the limit, but only just: leave the road as it is.
      level =
        level > now
          ? Math.max(now, levelFor(share + HYSTERESIS))
          : Math.min(now, levelFor(share - HYSTERESIS));
    }
    if (hasQueue) level = Math.max(level, SLOW);
    return level === FREE && !isMain ? NOTHING : level;
  }

  /** Share of the free-flow speed traffic runs at on a stretch. */
  private shareOf(stretch: number): number {
    const { edges, previous, next } = this.stretches as RoadStretches;
    let spent = this.spent[stretch];
    let expected = this.expected[stretch];
    // A vehicle on its way counts on each stretch it passes, so not the sum.
    let seen = this.seen[stretch];
    for (const neighbour of [previous[stretch], next[stretch]]) {
      if (neighbour === -1) continue;
      spent += NEIGHBOUR_SHARE * this.spent[neighbour];
      expected += NEIGHBOUR_SHARE * this.expected[neighbour];
      seen = Math.max(seen, NEIGHBOUR_SHARE * this.seen[neighbour]);
    }
    const trust =
      Math.min(1, Math.max(0, (seen - 1) / (TRUSTED_VEHICLES - 1))) *
      Math.min(1, spent / TRUSTED_SECONDS);
    const alone =
      Math.min(this.options.background(edges[stretch][0].highway), this.zones[stretch]) *
      this.options.network.getWeatherFactor() *
      this.incidents[stretch];
    return trust > 0 ? trust * (expected / spent) + (1 - trust) * alone : alone;
  }

  private fade(): void {
    if (this.secondsSinceUpdate === 0) return;
    const kept = Math.exp(-this.secondsSinceUpdate / MEMORY_S);
    this.secondsSinceUpdate = 0;
    const { spent, expected, seen } = this;
    for (let i = 0; i < seen.length; i++) {
      if (seen[i] === 0) continue;
      const left = seen[i] * kept;
      if (left < 0.01) {
        seen[i] = 0;
        spent[i] = 0;
        expected[i] = 0;
      } else {
        seen[i] = left;
        spent[i] *= kept;
        expected[i] *= kept;
      }
    }
  }

  private refreshIncidents(): void {
    const { network } = this.options;
    if (network.incidentVersion === this.incidentVersion) return;
    this.incidentVersion = network.incidentVersion;
    const before = this.incidents.slice();
    this.incidents.fill(1);
    const { ofEdge, edges } = this.stretches as RoadStretches;
    const factors = network.incidentSpeedFactors();
    const closures = new Map<string, Closure>();
    for (const [id, factor] of factors) {
      const edge = network.getEdge(id);
      const stretch = edge ? ofEdge[network.edgeIndexOf(edge)] : -1;
      if (stretch < 0) continue;
      if (factor === 0) {
        for (const closure of this.closuresOn(stretch, (each) => factors.get(each.id) === 0)) {
          const [way, from, to] = closure.road;
          closures.set(pieceKey(way, from, to), closure);
        }
      }
      if (this.incidents[stretch] !== 1) continue;
      let length = 0;
      let slowed = 0;
      for (const each of edges[stretch]) {
        length += each.distance;
        // A closure is shown as one, and says nothing about the road before it.
        slowed += each.distance / (factors.get(each.id) || 1);
      }
      this.incidents[stretch] = length / slowed;
    }
    this.closures = closures;
    // What an incident slowed is better as soon as that is over.
    for (let stretch = 0; stretch < before.length; stretch++) {
      if (this.incidents[stretch] > before[stretch]) this.betterFor[stretch] = BETTER_FOR_S;
    }
  }

  /**
   * The closed parts of a stretch, each as long as it goes on along one way. A
   * closure is often a few metres long, but it closes the road up to the junctions
   * on both sides.
   */
  private closuresOn(stretch: number, isClosed: (edge: Edge) => boolean): Closure[] {
    const { edges, pieces } = this.stretches as RoadStretches;
    const road = edges[stretch];
    const closed = road.map(isClosed);
    for (let i = 1; i < road.length; i++) {
      if (closed[i - 1] && !hasJunction(road[i - 1], road[i])) closed[i] = true;
    }
    for (let i = road.length - 1; i > 0; i--) {
      if (closed[i] && !hasJunction(road[i - 1], road[i])) closed[i - 1] = true;
    }
    const closures: Closure[] = [];
    // A piece has one edge from each of its points to the next.
    let k = 0;
    for (const [way, from, to] of pieces[stretch]) {
      const step = Math.sign(to - from);
      let start = -1;
      for (let at = from; at !== to + step; at += step) {
        if (at !== to && closed[k++]) {
          if (start === -1) start = at;
        } else if (start !== -1) {
          const isWhole = start === from && at === to;
          closures.push({ road: [way, start, at, CLOSED], stretch, isWhole });
          start = -1;
        }
      }
    }
    return closures;
  }

  private refreshZones(): void {
    if (!this.zonesStale) return;
    this.zonesStale = false;
    const { count, edges, main } = this.stretches as RoadStretches;
    for (let stretch = 0; stretch < count; stretch++) {
      if (main[stretch] === 0) continue;
      const middle = edges[stretch][edges[stretch].length >> 1];
      this.zones[stretch] = this.options.heatZoneFactor(middle.start.coordinates);
    }
  }
}

/** Whether one can turn off between an edge and the next on the same road. */
function hasJunction(edge: Edge, next: Edge): boolean {
  return edge.end.connections.some(({ end }) => end !== next.end && end !== edge.start);
}

const pieceKey = (way: number, from: number, to: number): string => `${way}:${from}:${to}`;

function levelFor(share: number): number {
  let level = FREE;
  for (const limit of LIMITS) if (share < limit) level++;
  return level;
}
