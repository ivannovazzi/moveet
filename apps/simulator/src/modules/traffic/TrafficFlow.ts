import {
  roadLanes,
  roadWidthMeters,
  VEHICLE_LENGTH_M,
  type SignalUpdate,
  type StandingReason,
} from "@moveet/shared-types";
import type { Edge, Node, Route, SignalDTO, Vehicle, VehicleType } from "../../types";
import type { Rng } from "../../utils/rng";
import type { SimulationStep, SimulationSystem } from "../SimulationEngine";
import { getProfile } from "../../utils/vehicleProfiles";
import { brakeTo, idmAcceleration, type DriverParams } from "./idm";
import {
  AMBER_DECEL,
  bearingDifference,
  buildSignals,
  redSeconds,
  signalColor,
  signalState,
  type SignalApproach,
  type SignalController,
} from "./signals";
import { buildYieldRules, type YieldRule } from "./priority";

/** What the traffic needs to know about the road network. */
export interface FlowNetwork {
  /** Every edge whose end carries a signal, stop or give-way sign. */
  getControlledEdges(): Edge[];
  /** Number of edges, and the number of one of them, or -1 when it is not on the map. */
  readonly edgeCount: number;
  edgeIndexOf(edge: Edge): number;
  /** Edges ending in each of `nodes`. */
  getIncomingEdges(nodes: ReadonlySet<Node>): Map<Node, Edge[]>;
  /** Changes with every change of the incidents. */
  readonly incidentVersion: number;
  /** Speed multiplier (0, 1] of the incidents on an edge. */
  incidentSpeedFactor(edgeId: string): number;
  /** Whether an incident closes an edge to everybody not on it already. */
  isClosed(edgeId: string): boolean;
}

export interface TrafficFlowOptions {
  network: FlowNetwork;
  /** Source of the signal offsets. */
  random: Rng;
  /** Simulated time, epoch ms. */
  now: () => number;
  /** The vehicle registered under an id, to notice removals and resets. */
  vehicle: (id: string) => Vehicle | undefined;
  /** Picks where a vehicle without a route turns at the end of `from`. */
  wander: (vehicle: Vehicle, from: Edge) => Edge | null;
}

/** What {@link TrafficFlow.getStats} reports: the figures of `TrafficStatsDTO`. */
export interface TrafficFlowStats {
  /** Times a vehicle came to a stand in traffic (a stop at a destination is not one). */
  stops: number;
  /** Of these, the ones in the queue of a red signal. */
  signalStops: number;
  /** Seconds lost to red signals, against driving on at the desired speed. */
  signalDelaySeconds: number;
  /** Vehicles standing in signal queues: the most at one stop line, and the average in total. */
  maxQueue: number;
  meanQueued: number;
  /** The stop lines with the longest queues. */
  longestQueues: Array<{ signalId: string; edgeId: string; maxQueue: number }>;
  /** Vehicles pulled over to break a circular blockage. */
  gridlocksResolved: number;
}

// ─── Constants (SI units) ─────────────────────────────────────────────

/** Bumper-to-bumper distance in a standing queue, m. */
const QUEUE_GAP_M = 2;
/** Time gap to a moving leader, s. */
const HEADWAY_S = 1.2;
/** Distance never undercut, whatever the braking it takes, m. */
const HARD_GAP_M = 0.5;
/** A stop line lies this far before the node. */
const STOP_LINE_M = 0.5;
const LINE_TOLERANCE_M = 0.1;
const LONGEST_M = 12;
/** Hardest braking a driver uses for a road feature, and at all. */
const HARD_BRAKE = 4.5;
const EMERGENCY_BRAKE = 9;

/** A standing vehicle further from a signal than this is held up by something else. */
const QUEUE_REACH_M = 300;

/** Below this a vehicle counts as standing (5 km/h); above twice this it moves again. */
const STANDING = 1.4;
/** Below this a vehicle on a road with priority lets others go first. */
const MOVING = 1;
/** Speed a vehicle rolls to a stop at its destination with. */
const ARRIVAL_SPEED = 2;
/** Turns up to this angle are taken at full speed. */
const STRAIGHT_DEG = 30;
/** Speed past a give-way sign when nobody is coming. */
const GIVE_WAY_SPEED = 4;
/** Standing time at a stop sign, and for a three-point turn. */
const STOP_SIGN_S = 2;
const U_TURN_S = 15;
/** A vehicle with priority arriving within this time is let through. */
const PRIORITY_GAP_S = 4;
/** After this long at a sign a driver takes any physical gap. */
const PATIENCE_S = 20;

/** For how long others hold back for a vehicle joining from the kerb. */
const COURTESY_S = 60;
/** Then they drive on for this long before they hold back again. */
const COURTESY_PAUSE_S = 10;

/** A lane change must gain this much room, and is considered this often. */
const LANE_GAIN_M = 10;
const LANE_CHANGE_MS = 4_000;
/** Vehicles in other lanes further ahead than this do not matter to it, m. */
const LANE_CHANGE_M = 25;

/** How far back a vehicle joining a lane looks. */
const MERGE_LOOKBACK_M = 40;
const MERGE_LOOKBACK_EDGES = 6;

/** A circular blockage is broken once its members have stood this long. */
const GRIDLOCK_S = 10;
const GRIDLOCK_CHECK_MS = 5_000;
/** One in this many of its members pulls over, for at least this long. */
const GRIDLOCK_SHARE = 2;
const GRIDLOCK_WAIT_MS = 30_000;
/** For how long nobody else may take the room that makes. */
const GRIDLOCK_CLEAR_MS = 120_000;

/** Between two vehicles standing nose to tail there are never more edges than this. */
const CIRCLE_EDGES = 20;

/** Stop lines listed in the stats. */
const LONGEST_QUEUES = 10;

/**
 * Speed a turn of `angle` degrees is taken at: 40 km/h for a bend, 20 km/h
 * around a right-angle corner, 7 km/h for a hairpin.
 */
export function turnSpeed(angle: number): number {
  if (angle <= STRAIGHT_DEG) return Infinity;
  if (angle <= 90) return 11.1 - ((angle - STRAIGHT_DEG) / 60) * 5.5;
  return 5.6 - ((angle - 90) / 90) * 3.6;
}

/** Lanes in the direction of the edge: OSM counts both directions of a two-way road. */
export function lanesAlong(edge: Edge): number {
  const lanes = edge.lanes ?? 1;
  return edge.oneway ? lanes : Math.max(1, Math.floor(lanes / 2));
}

/** How far the middle of a vehicle at the kerb is off the edge of the road, m. */
export const KERB_M = 0.3;

/** The road as the map draws it. Edges that were not built from a map's data get their class's. */
export function roadShapeOf(edge: Edge): { widthMeters: number; lanes: number } {
  const tags = { highway: edge.highway, oneway: edge.oneway ? "yes" : undefined };
  return {
    widthMeters: edge.widthMeters ?? roadWidthMeters(tags),
    lanes: edge.drawnLanes ?? roadLanes(tags),
  };
}

/**
 * The vehicles in one lane, linked by {@link FlowVehicle.ahead} and
 * {@link FlowVehicle.behind}: whoever is asked about knows its place, and joining
 * or leaving a long queue moves nobody else.
 */
interface Lane {
  first: FlowVehicle | null;
  last: FlowVehicle | null;
}

/** An edge with the vehicles on it. */
interface FlowEdge {
  edge: Edge;
  /** Of {@link edge}. */
  start: Node;
  end: Node;
  bearing: number;
  length: number;
  /** Free-flow speed. */
  speed: number;
  lanes: Lane[];
  /** Vehicles on it, and how many of them are not all but standing. */
  count: number;
  moving: number;
  /** What the incidents make of it, as of the last step. */
  incidentFactor: number;
  isClosed: boolean;
  approach: SignalApproach | null;
  rule: FlowRule | null;
  /** Edges vehicles have come from, or are about to. */
  feeders: FlowEdge[];
  /** A vehicle at the kerb that has waited long enough to be let into the first lane. */
  joining: FlowVehicle | null;
  /** Until then only vehicles that were part of a gridlock here may drive in. */
  closedUntil: number;
}

interface FlowRule {
  kind: YieldRule["kind"];
  priority: Array<{ on: FlowEdge; beyond: number }>;
}

/** The traffic state of one vehicle. Positions are its front bumper. */
interface FlowVehicle {
  vehicle: Vehicle;
  driver: DriverParams;
  length: number;
  on: FlowEdge;
  lane: number;
  /** Metres from the start of the edge. */
  x: number;
  speed: number;
  /** Speed before this step, and distance covered in it: what the others saw. */
  speedBefore: number;
  moved: number;
  /** The step it last drove in. */
  step: number;
  /** In a lane; false at the kerb (dwelling, parked, waiting to join). */
  inLane: boolean;
  /** Its neighbours in that lane. */
  ahead: FlowVehicle | null;
  behind: FlowVehicle | null;
  /** When it left the road, and when it last began to wait for a gap. */
  offRoadSince: number;
  kerbSince: number;
  kerbUntil: number;

  route: Route | undefined;
  /** Index into the route of the edge it is on; -1 before the first one. */
  index: number;
  path: Array<FlowEdge | undefined>;
  /** Planned edges while it has no route. */
  wander: FlowEdge[];

  /** The vehicle keeping it standing. */
  blockedBy: FlowVehicle | null;
  standing: boolean;
  /** What keeps it from driving on, while it is slow or stands. */
  heldBy: StandingReason | null;
  /** When it last came to a complete stop; null while moving. */
  stoppedAt: number | null;
  /** The stop line whose queue it stands in. */
  queue: SignalApproach | null;
  /** Metres from there to that stop line. */
  toLine: number;
  /** Still making up for a red signal. */
  recovering: boolean;
  /** The signal that last held it up, until it is back to speed, and since when. */
  delayedBy: SignalApproach | null;
  delayedSince: number;
  /** Slowed by a stop line, a standing queue or a turn, or not yet back to speed after it. */
  disturbed: boolean;
  /** Sign or U-turn it has already stopped for, and since when it stands there. */
  served: FlowEdge | null;
  holdSince: number | null;
  laneChangeAt: number;
}

/** Counters over a span of simulated time; see {@link TrafficFlow.startTally}. */
export class TrafficTally {
  stops = 0;
  signalStops = 0;
  signalDelay = 0;
  gridlocks = 0;
  queuedSeconds = 0;
  seconds = 0;
  readonly maxQueues = new Map<SignalApproach, number>();
}

/** What {@link TrafficFlow.look} saw ahead; reused, so a step allocates nothing. */
interface View {
  /** Highest speed the road ahead allows for the next step. */
  limit: number;
  /** Distance to a stop line that holds the vehicle, or Infinity. */
  stop: number;
  stopSignal: SignalApproach | null;
  /** What the line is there for. */
  stopReason: StandingReason;
  /** The vehicle that leaves no room behind a sign. */
  blocker: FlowVehicle | null;
  leader: FlowVehicle | null;
  gap: number;
  /** The edges looked at, in order, and the lane taken on each. */
  edges: FlowEdge[];
  lanes: number[];
}

/**
 * Vehicles as traffic: they queue at red signals, follow each other across
 * edges and never share a piece of lane.
 *
 * Each step, every vehicle looks along its own route as far as it needs to
 * brake. What it follows is the last position everyone reported, so the outcome
 * does not depend on who is asked first; what it may actually cover is checked
 * against where the others are now, so two vehicles arriving from different
 * roads cannot enter the same gap.
 *
 * A vehicle that is not driving (dwelling at a stop, parked, not started,
 * relocated) stands at the kerb and is in nobody's way. It joins a lane when
 * there is a gap. The same move resolves gridlock: queues spill back across
 * edges, so a ring of full edges can end up waiting for itself, and then the
 * vehicle that has stood longest pulls over and lets the others through.
 *
 * Per-step work is one pass over the vehicles, each looking at the few edges
 * within braking distance.
 */
export class TrafficFlow implements SimulationSystem {
  readonly name = "traffic";
  private active: boolean;
  /** By edge number, as far as anybody has asked for them. */
  private edges: Array<FlowEdge | undefined> = [];
  /** Two ways drawn over the same nodes give two edges with one id: one road. */
  private readonly edgesById = new Map<string, FlowEdge>();
  private readonly vehicles = new Map<string, FlowVehicle>();
  private controllers: SignalController[] | null = null;
  /** By edge id. */
  private approaches = new Map<string, SignalApproach>();
  private rules = new Map<string, YieldRule>();
  /** By edge number: 1 where one of the two maps above has an entry. Most edges have none. */
  private controlled = new Uint8Array(0);

  /** Version of the incidents the edges know of. */
  private incidentVersion = -1;

  private step = 0;
  private nextGridlockCheck = 0;
  private readonly view: View = {
    limit: Infinity,
    stop: Infinity,
    stopSignal: null,
    stopReason: "signal",
    blocker: null,
    leader: null,
    gap: Infinity,
    edges: [],
    lanes: [],
  };

  /** Vehicles standing in signal queues now. */
  private queued = 0;
  private overall = new TrafficTally();
  /** {@link overall}, and one tally per measurement under way. */
  private readonly tallies = new Set<TrafficTally>([this.overall]);

  constructor(
    private readonly options: TrafficFlowOptions,
    enabled = true
  ) {
    this.active = enabled;
  }

  get enabled(): boolean {
    return this.active;
  }

  /** Turns the model on or off. Vehicles carry on from where they are. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.active) return;
    this.active = enabled;
    this.forgetVehicles();
  }

  /** Forgets every vehicle and signal (the roster or the map was replaced). */
  reset(): void {
    this.forgetVehicles();
    this.controllers = null;
    this.approaches = new Map();
    this.rules = new Map();
    this.nextGridlockCheck = 0;
    this.tallies.delete(this.overall);
    this.overall = new TrafficTally();
    this.tallies.add(this.overall);
  }

  private forgetVehicles(): void {
    for (const fv of this.vehicles.values()) this.leaveQueue(fv);
    this.vehicles.clear();
    this.edges = [];
    this.edgesById.clear();
    this.queued = 0;
  }

  // ─── Step ───────────────────────────────────────────────────────────

  beforeVehicles(): void {
    if (!this.active) return;
    this.step++;
    this.noteIncidents();
    for (const [id, fv] of this.vehicles) {
      const { vehicle } = fv;
      if (this.options.vehicle(id) !== vehicle) {
        this.takeOffRoad(fv);
        this.vehicles.delete(id);
        continue;
      }
      // Relocated, dispatched or restored: it is not where it drove to.
      if (
        !isSameEdge(vehicle.currentEdge, fv.on.edge) ||
        vehicle.progress * fv.on.length !== fv.x
      ) {
        this.place(fv);
      }
      fv.speedBefore = fv.speed;
      fv.moved = 0;
    }
  }

  /** Brings the edges up to date with the incidents. */
  private noteIncidents(): void {
    const { incidentVersion } = this.options.network;
    if (incidentVersion === this.incidentVersion) return;
    this.incidentVersion = incidentVersion;
    for (const on of this.edgesById.values()) this.noteIncidentsOn(on);
  }

  private noteIncidentsOn(on: FlowEdge): void {
    const { network } = this.options;
    on.incidentFactor = network.incidentSpeedFactor(on.edge.id);
    on.isClosed = network.isClosed(on.edge.id);
  }

  afterVehicles({ dtMs, now }: SimulationStep): void {
    if (!this.active) return;
    for (const fv of this.vehicles.values()) {
      if (fv.inLane && fv.step !== this.step) this.takeOffRoad(fv);
    }
    for (const tally of this.tallies) {
      tally.seconds += dtMs / 1000;
      tally.queuedSeconds += (this.queued * dtMs) / 1000;
    }
    if (now >= this.nextGridlockCheck) {
      this.nextGridlockCheck = now + GRIDLOCK_CHECK_MS;
      this.breakGridlocks(now);
    }
  }

  /**
   * Sets `vehicle.speed` so that moving at it for `dtMs` obeys signals, signs,
   * turns and the traffic ahead. Call {@link moved} once it has moved.
   *
   * @param desiredKmh  Speed the driver would choose on an empty road.
   * @param index       Its place on `route`; -1 before the first edge.
   */
  drive(
    vehicle: Vehicle,
    dtMs: number,
    desiredKmh: number,
    route: Route | undefined,
    index: number
  ): void {
    const fv = this.vehicles.get(vehicle.id) ?? this.track(vehicle);
    const now = this.options.now();
    const dt = dtMs / 1000;
    const desired = desiredKmh / 3.6;
    fv.step = this.step;
    if (fv.route !== route) {
      fv.route = route;
      fv.path = [];
      if (route) fv.wander = [];
    }
    fv.index = index;

    if (!fv.inLane && !this.joinLane(fv, dt, now)) {
      fv.speed = 0;
      vehicle.speed = 0;
      fv.disturbed = true;
      return;
    }

    this.look(fv, dt, now);
    const { view } = this;
    if (view.leader && fv.on.lanes.length > 1 && this.changeLane(fv, dt, now)) {
      this.look(fv, dt, now);
    }

    const { driver, speed } = fv;
    const { leader } = view;
    let accel: number;
    if (leader) {
      // The gap and speed at the start of the step, whether or not the leader
      // has already taken its turn in this one.
      accel = idmAcceleration(speed, desired, view.gap - leader.moved, leader.speedBefore, driver);
    } else {
      accel = idmAcceleration(speed, desired, Infinity, 0, driver);
    }
    let next = Math.max(0, speed + Math.max(accel, -EMERGENCY_BRAKE) * dt);
    if (view.limit < next) next = Math.max(view.limit, Math.min(next, speed - HARD_BRAKE * dt));
    let reach = leader ? view.gap - HARD_GAP_M : Infinity;
    if (view.stop !== Infinity) {
      let allowed = brakeTo(view.stop, 0, driver.decel, dt);
      if (allowed < speed - driver.decel * dt) allowed = brakeTo(view.stop, 0, HARD_BRAKE, dt);
      next = Math.min(next, allowed);
      reach = Math.min(reach, view.stop);
    }
    next = Math.max(0, Math.min(next, reach / dt));

    this.account(fv, next, desired, dt, now);
    this.setSpeed(fv, next);
    vehicle.speed = next * 3.6;
  }

  /** Records where the vehicle got to. */
  moved(vehicle: Vehicle): void {
    const fv = this.vehicles.get(vehicle.id);
    if (!fv?.inLane) return;
    const { view } = this;
    const left = fv.on;
    const stayed = isSameEdge(vehicle.currentEdge, left.edge);
    if (stayed && vehicle.progress * left.length >= fv.x) {
      const x = vehicle.progress * left.length;
      fv.moved = x - fv.x;
      fv.x = x;
    } else {
      let at = 0;
      fv.moved = left.length - fv.x;
      let passedStopLine = fv.queue?.edge === left.edge;
      while (at < view.edges.length && !isSameEdge(view.edges[at].edge, vehicle.currentEdge)) {
        fv.moved += view.edges[at].length;
        passedStopLine ||= fv.queue?.edge === view.edges[at].edge;
        at++;
      }
      if (stayed || at === view.edges.length) {
        // At a dead end a vehicle without a route is put back somewhere else.
        this.place(fv);
        return;
      }
      this.removeFromLane(fv);
      if (passedStopLine) this.leaveQueue(fv);
      fv.served = null;
      fv.holdSince = null;
      const on = view.edges[at];
      const x = vehicle.progress * on.length;
      fv.moved += x;
      this.insertInLane(fv, on, view.lanes[at], x);
    }
    if (vehicle.dwellUntil) {
      this.takeOffRoad(fv);
      vehicle.speed = 0;
    }
  }

  /** Where a vehicle without a route goes next, as already announced to the traffic. */
  nextWanderEdge(vehicle: Vehicle): Edge | undefined {
    const next = this.vehicles.get(vehicle.id)?.wander.shift();
    return next && next.edge.start === vehicle.currentEdge.end ? next.edge : undefined;
  }

  /** The lane the vehicle is in, 0 being the one at the kerb; null while it is off the road. */
  laneOf(vehicle: Vehicle): number | null {
    const fv = this.vehicles.get(vehicle.id);
    return fv?.inLane ? fv.lane : null;
  }

  /**
   * How far the vehicle can drive until it is next to one in a lane closer to the
   * kerb, or further from it: 0 when it is already, Infinity when nobody is near.
   */
  roomBeside(vehicle: Vehicle, atKerbSide: boolean): number {
    const fv = this.vehicles.get(vehicle.id);
    if (!fv?.inLane) return Infinity;
    let { on, lane } = fv;
    let start = 0;
    for (let k = 0; start - fv.x < LANE_CHANGE_M; k++) {
      let room = Infinity;
      for (let i = 0; i < on.lanes.length; i++) {
        if (atKerbSide ? i >= lane : i <= lane) continue;
        let next = on.lanes[i].last;
        while (next && start + next.x < fv.x - fv.length) next = next.ahead;
        if (next) room = Math.min(room, Math.max(0, start + next.x - next.length - fv.x));
      }
      if (room !== Infinity) return room;
      // Only what is decided: asking must not make a vehicle choose its way.
      const ahead = fv.route ? fv.path[(vehicle.edgeIndex ?? fv.index) + 1 + k] : fv.wander[k];
      if (!ahead) return Infinity;
      start += on.length;
      lane = laneOnto(ahead, on, lane);
      on = ahead;
    }
    return Infinity;
  }

  /**
   * Hands over the edges a vehicle without a route has chosen to take after its
   * own, until `take` returns false.
   */
  edgesAhead(vehicle: Vehicle, take: (edge: Edge) => boolean): void {
    const wander = this.vehicles.get(vehicle.id)?.wander ?? [];
    for (const { edge } of wander) if (!take(edge)) return;
  }

  /** Whether the vehicle is under way in this step, even if traffic holds it still. */
  isDriving(vehicle: Vehicle): boolean {
    return vehicle.dwellUntil === undefined && this.vehicles.get(vehicle.id)?.step === this.step;
  }

  /** What keeps a vehicle under way standing; null when nothing does. */
  heldBy(vehicle: Vehicle): StandingReason | null {
    const fv = this.vehicles.get(vehicle.id);
    if (!fv) return null;
    return fv.inLane ? fv.heldBy : "joining";
  }

  /**
   * Whether a stop line, a queue or a turn keeps the vehicle below the speed of
   * the road. Those delays are priced on their own, not as a slower road.
   */
  isDisturbed(vehicle: Vehicle): boolean {
    return this.vehicles.get(vehicle.id)?.disturbed ?? false;
  }

  /**
   * Whether the vehicle's speed says how its road runs: it is in a lane, and not
   * just waiting its turn. A queue that goes when the light turns green is no
   * congestion. One that takes longer than a whole cycle is.
   */
  showsTraffic(vehicle: Vehicle): boolean {
    const fv = this.vehicles.get(vehicle.id);
    if (!fv?.inLane) return false;
    const now = this.options.now();
    if (fv.delayedBy) return now - fv.delayedSince > fv.delayedBy.controller.cycle * 1000;
    return fv.holdSince === null || now - fv.holdSince > PATIENCE_S * 1000;
  }

  /** How many vehicles the signal queue the vehicle stands in has; 0 if it stands in none. */
  queueOf(vehicle: Vehicle): number {
    const fv = this.vehicles.get(vehicle.id);
    return fv?.inLane && fv.standing && fv.queue ? fv.queue.queue : 0;
  }

  // ─── Looking ahead ──────────────────────────────────────────────────

  private look(fv: FlowVehicle, dt: number, now: number): void {
    const { view } = this;
    const { driver } = fv;
    view.limit = Infinity;
    view.stop = Infinity;
    view.stopSignal = null;
    view.blocker = null;
    view.edges.length = 0;
    view.lanes.length = 0;

    let leader = fv.ahead;
    let gap = leader ? leader.x - leader.length - fv.x : Infinity;
    if (fv.on.joining && fv.lane === 0) {
      const space = this.letIn(fv, fv.on.joining, -fv.x);
      if (space < gap) {
        leader = fv.on.joining;
        gap = space;
      }
    }

    const fastest = fv.speed + driver.accel * dt;
    let horizon =
      Math.max(
        fastest * dt + (fastest * fastest) / (2 * driver.decel),
        3 * driver.headway * fastest
      ) +
      LONGEST_M +
      QUEUE_GAP_M;
    let on = fv.on;
    let laneIndex = fv.lane;
    let distance = on.length - fv.x;
    for (let k = 0; distance <= horizon; k++) {
      let next = this.edgeAhead(fv, k);
      const closed = next !== null && closesAhead(on, next);
      if (closed && !fv.route) {
        // Chosen before the road closed: a vehicle without a route picks again.
        // It gets the closed road itself when there is no other way to go.
        fv.wander.length = k;
        next = this.edgeAhead(fv, k);
      }
      if (!next) {
        view.limit = Math.min(view.limit, brakeTo(distance, ARRIVAL_SPEED, driver.decel, dt));
        break;
      }
      if (view.stop === Infinity) {
        const line = distance - Math.min(STOP_LINE_M, on.length / 2);
        const uTurn = next.end === on.start;
        if (on.approach && this.isHeld(fv, on.approach, line, dt, now)) {
          view.stop = Math.max(0, line);
          view.stopSignal = on.approach;
          view.stopReason = "signal";
        } else if ((on.rule || uTurn) && this.mustHalt(fv, on, uTurn, k, line, dt, now)) {
          view.stop = Math.max(0, line);
          if (view.blocker) view.stopReason = "queue";
          else view.stopReason = on.rule ? "give_way" : "turning";
        } else if (closed && closesAhead(on, next)) {
          // Waits at the barrier for a way round, or for the road to open.
          view.stop = Math.max(0, line);
          view.stopReason = "closure";
        } else if (next.closedUntil > now && on.closedUntil <= now && canStop(fv, line)) {
          // Kept clear for those who were part of a gridlock there.
          view.stop = Math.max(0, line);
          view.stopReason = "queue";
        }
        if (view.stop !== Infinity) {
          // Only a vehicle still sticking out over the stop line matters now.
          horizon = Math.min(horizon, distance + LONGEST_M + QUEUE_GAP_M);
        } else {
          const angle = bearingDifference(on.bearing, next.bearing);
          const allowed = Math.min(turnSpeed(angle), next.speed * next.incidentFactor);
          if (allowed < fastest) {
            view.limit = Math.min(view.limit, brakeTo(distance, allowed, driver.decel, dt));
          }
        }
      }
      laneIndex = laneOnto(next, on, laneIndex);
      if (!next.feeders.includes(on)) next.feeders.push(on);
      view.edges.push(next);
      view.lanes.push(laneIndex);
      if (!leader && next.count > 0) {
        const { last } = next.lanes[laneIndex];
        if (last && last !== fv) {
          leader = last;
          gap = distance + last.x - last.length;
        }
      }
      if (next.joining && laneIndex === 0) {
        const space = this.letIn(fv, next.joining, distance);
        if (space < gap) {
          leader = next.joining;
          gap = space;
        }
      }
      distance += next.length;
      on = next;
    }
    view.leader = leader;
    view.gap = gap;
  }

  /**
   * Distance to the rear of a vehicle waiting at the kerb if this one can still
   * stop to let it in, else Infinity. `start` is where its edge begins.
   */
  private letIn(fv: FlowVehicle, joining: FlowVehicle, start: number): number {
    const space = start + joining.x - joining.length;
    return space >= QUEUE_GAP_M + fv.speed ** 2 / (2 * fv.driver.decel) ? space : Infinity;
  }

  /** The `k`-th edge after the one the vehicle is on, or null at its destination. */
  private edgeAhead(fv: FlowVehicle, k: number): FlowEdge | null {
    const { route } = fv;
    if (route) {
      const i = fv.index + 1 + k;
      if (i >= route.edges.length) return null;
      fv.path[i] ??= this.edgeFor(route.edges[i]);
      return fv.path[i] as FlowEdge;
    }
    if (k >= fv.wander.length) {
      const from = k === 0 ? fv.on : fv.wander[k - 1];
      const next = this.options.wander(fv.vehicle, from.edge);
      if (next?.start !== from.edge.end) return null;
      fv.wander.push(this.edgeFor(next));
    }
    return fv.wander[k];
  }

  /** Whether a signal makes the vehicle stop at `line` metres. */
  private isHeld(
    fv: FlowVehicle,
    approach: SignalApproach,
    line: number,
    dt: number,
    now: number
  ): boolean {
    const color = signalColor(approach.controller, approach.phase, now);
    if (color === "G") return false;
    const { speed } = fv;
    if (color === "Y") return line >= speed * dt + (speed * speed) / (2 * AMBER_DECEL);
    // Too close to stop when it turned red: it entered on amber. A vehicle
    // standing at the line is held whatever rounding says about its position.
    return line + LINE_TOLERANCE_M >= (speed * speed) / (2 * EMERGENCY_BRAKE);
  }

  /** Whether a sign or a U-turn makes the vehicle stop at `line` metres. */
  private mustHalt(
    fv: FlowVehicle,
    on: FlowEdge,
    uTurn: boolean,
    k: number,
    line: number,
    dt: number,
    now: number
  ): boolean {
    if (fv.served === on) return false;
    const { rule } = on;
    const atLine = k === 0 && line < 1 && fv.speed < 0.3;
    if (atLine) fv.holdSince ??= now;
    const waited = atLine ? (now - (fv.holdSince as number)) / 1000 : 0;
    // Nobody joins a road with priority into its last gap: a roundabout filled to
    // the last place cannot turn any more.
    if (rule && k === 0 && line < 15) this.view.blocker = this.crowding(fv);
    const clear =
      this.view.blocker === null &&
      (!rule || waited >= PATIENCE_S || !this.isPriorityTrafficNear(rule));

    if (rule?.kind === "give_way" && !uTurn) {
      if (k === 0 && line < 15 && !clear) return true;
      const { view } = this;
      view.limit = Math.min(view.limit, brakeTo(line, GIVE_WAY_SPEED, fv.driver.decel, dt));
      return false;
    }
    if (atLine && waited >= (uTurn ? U_TURN_S : STOP_SIGN_S) && clear) {
      fv.served = on;
      return false;
    }
    return true;
  }

  /** The vehicle on the road ahead that leaves too little room to join behind it. */
  private crowding(fv: FlowVehicle): FlowVehicle | null {
    const needed = fv.length + 2 * QUEUE_GAP_M + VEHICLE_LENGTH_M.car;
    let distance = 0;
    let on = fv.on;
    let lane = fv.lane;
    for (let k = 0; distance < needed + LONGEST_M; k++) {
      const next = this.edgeAhead(fv, k);
      if (!next) return null;
      lane = laneOnto(next, on, lane);
      const { last } = next.lanes[lane];
      if (last && last !== fv) {
        // One that drives on makes room by itself.
        const crowded = last.speed < STANDING && distance + last.x - last.length < needed;
        return crowded ? last : null;
      }
      distance += next.length;
      on = next;
    }
    return null;
  }

  private isPriorityTrafficNear(rule: FlowRule): boolean {
    for (const { on, beyond } of rule.priority) {
      if (on.moving === 0) continue;
      for (const { first } of on.lanes) {
        for (let other = first; other; other = other.behind) {
          if (other.speed < MOVING) continue;
          if (beyond + on.length - other.x < other.speed * PRIORITY_GAP_S) return true;
        }
      }
    }
    return false;
  }

  // ─── Lanes ──────────────────────────────────────────────────────────

  private changeLane(fv: FlowVehicle, dt: number, now: number): boolean {
    const { view } = this;
    if (now < fv.laneChangeAt || view.gap > QUEUE_GAP_M + 2 * HEADWAY_S * (fv.speed + 2)) {
      return false;
    }
    fv.laneChangeAt = now + LANE_CHANGE_MS;
    for (const lane of [fv.lane - 1, fv.lane + 1]) {
      if (lane < 0 || lane >= fv.on.lanes.length) continue;
      const room = this.roomInLane(fv, lane, dt, false);
      if (room > Math.max(0, view.gap) + LANE_GAIN_M) {
        this.removeFromLane(fv);
        this.insertInLane(fv, fv.on, lane, fv.x);
        return true;
      }
    }
    return false;
  }

  /** Free distance ahead of the vehicle in `lane`, or -1 when it does not fit there. */
  private roomInLane(fv: FlowVehicle, lane: number, dt: number, impatient: boolean): number {
    let ahead = fv.on.lanes[lane].last;
    let behind: FlowVehicle | null = null;
    while (ahead && ahead.x < fv.x) {
      behind = ahead;
      ahead = ahead.ahead;
    }
    const tail = fv.x - fv.length;
    if (behind && !fitsAhead(behind, tail - behind.x, dt, impatient)) return -1;
    if (!behind && !this.isClearBehind(fv.on, tail, dt, impatient, 0)) return -1;
    let room: number;
    if (ahead) {
      room = ahead.x - ahead.length - fv.x;
    } else {
      room = fv.on.length - fv.x;
      const next = this.edgeAhead(fv, 0);
      const last = next?.count ? next.lanes[laneOnto(next, fv.on, lane)].last : null;
      if (last) {
        room += last.x - last.length;
      } else {
        room += Math.max(LONGEST_M, next?.length ?? 0);
      }
    }
    return room < HARD_GAP_M ? -1 : room;
  }

  /** Whether nobody about to enter `on` is too close to a rear bumper at `tail` metres. */
  private isClearBehind(
    on: FlowEdge,
    tail: number,
    dt: number,
    impatient: boolean,
    depth: number
  ): boolean {
    if (tail > MERGE_LOOKBACK_M || depth === MERGE_LOOKBACK_EDGES) return true;
    for (const feeder of on.feeders) {
      let empty = true;
      for (const { first } of feeder.lanes) {
        if (!first) continue;
        empty = false;
        if (!fitsAhead(first, tail + feeder.length - first.x, dt, impatient)) return false;
      }
      if (empty && !this.isClearBehind(feeder, tail + feeder.length, dt, impatient, depth + 1)) {
        return false;
      }
    }
    return true;
  }

  /** Moves a vehicle from the kerb into the lane with the most room, if there is a gap. */
  private joinLane(fv: FlowVehicle, dt: number, now: number): boolean {
    if (now < fv.kerbUntil) return false;
    const waited = (now - fv.kerbSince) / 1000;
    const impatient = waited > PATIENCE_S;
    if (waited > PATIENCE_S + COURTESY_S) {
      // The road ahead of it is full: those who held back drive on.
      if (fv.on.joining === fv) fv.on.joining = null;
      fv.kerbSince = now - (PATIENCE_S - COURTESY_PAUSE_S) * 1000;
    } else if (impatient) {
      const { joining } = fv.on;
      if (!joining || joining.offRoadSince > fv.offRoadSince) fv.on.joining = fv;
    }
    let best = -1;
    let bestRoom = 0;
    for (let lane = 0; lane < fv.on.lanes.length; lane++) {
      const room = this.roomInLane(fv, lane, dt, impatient);
      if (room > bestRoom) {
        best = lane;
        bestRoom = room;
      }
    }
    if (best < 0) return false;
    if (fv.on.joining === fv) fv.on.joining = null;
    this.insertInLane(fv, fv.on, best, fv.x);
    fv.inLane = true;
    // Setting off is not a stop.
    fv.standing = true;
    return true;
  }

  private insertInLane(fv: FlowVehicle, on: FlowEdge, lane: number, x: number): void {
    const queue = on.lanes[lane];
    let ahead = queue.last;
    let behind: FlowVehicle | null = null;
    while (ahead && ahead.x < x) {
      behind = ahead;
      ahead = ahead.ahead;
    }
    fv.ahead = ahead;
    fv.behind = behind;
    if (ahead) ahead.behind = fv;
    else queue.first = fv;
    if (behind) behind.ahead = fv;
    else queue.last = fv;
    on.count++;
    if (fv.speed >= MOVING) on.moving++;
    fv.on = on;
    fv.lane = lane;
    fv.x = x;
  }

  private removeFromLane(fv: FlowVehicle): void {
    const { on, ahead, behind } = fv;
    const queue = on.lanes[fv.lane];
    if (ahead) ahead.behind = behind;
    else queue.first = behind;
    if (behind) behind.ahead = ahead;
    else queue.last = ahead;
    fv.ahead = null;
    fv.behind = null;
    on.count--;
    if (fv.speed >= MOVING) on.moving--;
  }

  /** For a vehicle in a lane. */
  private setSpeed(fv: FlowVehicle, speed: number): void {
    if (speed >= MOVING !== fv.speed >= MOVING) fv.on.moving += speed >= MOVING ? 1 : -1;
    fv.speed = speed;
  }

  /** Puts a vehicle at the kerb, out of everyone's way. */
  private takeOffRoad(fv: FlowVehicle): void {
    if (fv.inLane) this.removeFromLane(fv);
    if (fv.on.joining === fv) fv.on.joining = null;
    this.leaveQueue(fv);
    fv.inLane = false;
    fv.offRoadSince = this.options.now();
    fv.kerbSince = fv.offRoadSince;
    fv.kerbUntil = 0;
    fv.speed = 0;
    fv.blockedBy = null;
    fv.standing = false;
    fv.heldBy = null;
    fv.stoppedAt = null;
    fv.recovering = false;
    fv.delayedBy = null;
    fv.disturbed = true;
    fv.served = null;
    fv.holdSince = null;
  }

  // ─── Vehicles and edges ─────────────────────────────────────────────

  private track(vehicle: Vehicle): FlowVehicle {
    const on = this.edgeFor(vehicle.currentEdge);
    const fv: FlowVehicle = {
      vehicle,
      driver: driverOf(vehicle.type),
      length: VEHICLE_LENGTH_M[vehicle.type],
      on,
      lane: 0,
      x: vehicle.progress * on.length,
      speed: 0,
      speedBefore: 0,
      moved: 0,
      step: this.step,
      inLane: false,
      ahead: null,
      behind: null,
      offRoadSince: this.options.now(),
      kerbSince: this.options.now(),
      kerbUntil: 0,
      route: undefined,
      index: -1,
      path: [],
      wander: [],
      blockedBy: null,
      standing: false,
      heldBy: null,
      stoppedAt: null,
      queue: null,
      toLine: 0,
      recovering: false,
      delayedBy: null,
      delayedSince: 0,
      disturbed: true,
      served: null,
      holdSince: null,
      laneChangeAt: 0,
    };
    this.vehicles.set(vehicle.id, fv);
    return fv;
  }

  /** Takes over a position the vehicle was put at from outside. */
  private place(fv: FlowVehicle): void {
    this.takeOffRoad(fv);
    fv.on = this.edgeFor(fv.vehicle.currentEdge);
    fv.lane = 0;
    fv.x = fv.vehicle.progress * fv.on.length;
    fv.wander = [];
  }

  private edgeFor(edge: Edge): FlowEdge {
    const index = this.options.network.edgeIndexOf(edge);
    // -1 is an edge to turn round on: not on the map, but with the id of one that is.
    const known = index >= 0 ? this.edges[index] : undefined;
    if (known) return known;
    // In full at once: one that grew from the far end would be slow to read.
    if (this.edges.length === 0)
      this.edges = new Array(this.options.network.edgeCount).fill(undefined);
    const twin = this.edgesById.get(edge.id);
    if (twin) {
      if (index >= 0) this.edges[index] = twin;
      return twin;
    }
    this.ensureControls();
    const created: FlowEdge = {
      edge,
      start: edge.start,
      end: edge.end,
      bearing: edge.bearing,
      length: Math.max(edge.distance * 1000, 0.001),
      speed: (edge.freeFlowSpeed ?? edge.maxSpeed) / 3.6,
      lanes: Array.from({ length: lanesAlong(edge) }, () => ({ first: null, last: null })),
      count: 0,
      moving: 0,
      incidentFactor: 1,
      isClosed: false,
      approach: this.approaches.get(edge.id) ?? null,
      rule: null,
      feeders: [],
      joining: null,
      closedUntil: 0,
    };
    if (index >= 0) this.edges[index] = created;
    this.edgesById.set(edge.id, created);
    this.noteIncidentsOn(created);
    const rule = this.rules.get(edge.id);
    if (rule) {
      created.rule = {
        kind: rule.kind,
        priority: rule.priority.map((p) => ({ on: this.edgeFor(p.edge), beyond: p.beyond })),
      };
    }
    return created;
  }

  /** Works out signal plans and priority rules on first use. */
  private ensureControls(): SignalController[] {
    if (this.controllers) return this.controllers;
    const { network, random } = this.options;
    const controlled = network.getControlledEdges();
    this.controllers = buildSignals(
      controlled.filter((edge) => edge.control === "signal"),
      random
    );
    for (const { approaches } of this.controllers) {
      for (const approach of approaches) this.approaches.set(approach.edge.id, approach);
    }
    const signed = controlled.filter((edge) => edge.control !== "signal");
    for (const rule of buildYieldRules(signed, (nodes) => network.getIncomingEdges(nodes))) {
      this.rules.set(rule.edge.id, rule);
    }
    this.controlled = new Uint8Array(network.edgeCount);
    for (const { start } of controlled) {
      // By id, because parallel roads between two nodes share theirs.
      for (const edge of start.connections) {
        if (!this.approaches.has(edge.id) && !this.rules.has(edge.id)) continue;
        this.controlled[network.edgeIndexOf(edge)] = 1;
      }
    }
    return this.controllers;
  }

  // ─── Queues, stops and lost time ────────────────────────────────────

  private account(fv: FlowVehicle, next: number, desired: number, dt: number, now: number): void {
    const { leader, stopSignal, stop, gap, blocker, limit } = this.view;
    const held = stop !== Infinity;
    const atLine = held && (!leader || stop <= gap);

    fv.blockedBy = null;
    fv.heldBy = null;
    if (next < STANDING) {
      if (atLine) {
        fv.heldBy = this.view.stopReason;
        if (stopSignal) this.enterQueue(fv, stopSignal, stop);
        // Green would not help: there is no room behind the stop line.
        if (leader && gap - stop < QUEUE_GAP_M) fv.blockedBy = leader;
        else fv.blockedBy = blocker;
      } else if (leader) {
        fv.blockedBy = leader;
        fv.heldBy = "queue";
        const toLine = leader.toLine + leader.length + gap;
        if (leader.queue && toLine < QUEUE_REACH_M) {
          fv.heldBy = "signal";
          this.enterQueue(fv, leader.queue, toLine);
        }
      }
      if (!fv.standing) {
        fv.standing = true;
        for (const tally of this.tallies) {
          tally.stops++;
          if (fv.queue) tally.signalStops++;
        }
      }
    } else if (next > 2 * STANDING) {
      fv.standing = false;
    }
    if (next < 0.1) fv.stoppedAt ??= now;
    else if (next > 0.5) fv.stoppedAt = null;

    if (stopSignal) fv.recovering = true;
    const signal = stopSignal ?? fv.queue;
    if (signal && signal !== fv.delayedBy) {
      fv.delayedBy = signal;
      fv.delayedSince = now;
    }
    if (fv.queue || fv.recovering) {
      const lost = dt * Math.max(0, 1 - next / desired);
      for (const tally of this.tallies) tally.signalDelay += lost;
      if (next >= 0.9 * desired) {
        fv.recovering = false;
        fv.delayedBy = null;
        this.leaveQueue(fv);
      }
    }

    const slowed = next < 0.9 * desired;
    if (
      held ||
      next < STANDING ||
      (slowed && next >= limit - 1e-6) ||
      (leader?.disturbed && next < 0.7 * desired)
    ) {
      fv.disturbed = true;
    } else if (!slowed) fv.disturbed = false;
  }

  private enterQueue(fv: FlowVehicle, approach: SignalApproach, toLine: number): void {
    fv.toLine = toLine;
    if (fv.queue === approach) return;
    this.leaveQueue(fv);
    fv.queue = approach;
    fv.recovering = true;
    approach.queue++;
    this.queued++;
    for (const tally of this.tallies) {
      if (approach.queue > (tally.maxQueues.get(approach) ?? 0)) {
        tally.maxQueues.set(approach, approach.queue);
      }
    }
  }

  private leaveQueue(fv: FlowVehicle): void {
    if (!fv.queue) return;
    fv.queue.queue--;
    this.queued--;
    fv.queue = null;
  }

  // ─── Gridlock ───────────────────────────────────────────────────────

  /**
   * Finds vehicles that wait for each other in a circle and makes some of them
   * pull over, starting with the one that has stood longest. The road they
   * stand on is closed to others for a while, or the next in line would take the
   * room and the circle would stay full. Everyone waits for at most one vehicle,
   * so following `blockedBy` from each standing vehicle visits every circle
   * once. A chain that ends at a signal, a sign or a moving vehicle resolves
   * itself.
   */
  private breakGridlocks(now: number): void {
    const seen = new Map<FlowVehicle, FlowVehicle>();
    for (const start of this.vehicles.values()) {
      let at: FlowVehicle | null = start;
      while (at && !seen.has(at) && isStuck(at, now)) {
        seen.set(at, start);
        at = at.blockedBy;
      }
      if (!at || seen.get(at) !== start) continue;
      const circle: FlowVehicle[] = [];
      let first = 0;
      let member = at;
      do {
        if ((member.stoppedAt as number) < (circle[first] ?? member).stoppedAt!) {
          first = circle.length;
        }
        circle.push(member);
        this.closeRoad(member, now + GRIDLOCK_CLEAR_MS);
        member = member.blockedBy as FlowVehicle;
      } while (member !== at);
      for (let i = 0; i === 0 || i + GRIDLOCK_SHARE <= circle.length; i += GRIDLOCK_SHARE) {
        const out = circle[(first + i) % circle.length];
        this.takeOffRoad(out);
        out.kerbUntil = now + GRIDLOCK_WAIT_MS;
      }
      for (const tally of this.tallies) tally.gridlocks++;
    }
  }

  /** Closes the road from a vehicle to the one it waits for to anybody else. */
  private closeRoad(fv: FlowVehicle, until: number): void {
    const { on } = fv.blockedBy as FlowVehicle;
    let edge: FlowEdge | null = fv.on;
    for (let k = 0; edge && k <= CIRCLE_EDGES; k++) {
      edge.closedUntil = until;
      if (edge === on) return;
      edge = this.edgeAhead(fv, k);
    }
  }

  // ─── Expected delays, for ETAs ──────────────────────────────────────

  /**
   * Seconds a `driver` going at `speedKmh` loses on average at the
   * end of `edge`: the expected wait of a random arrival at the signal
   * (Webster's uniform delay, r² / 2C) or the time at the sign, plus braking
   * and accelerating again.
   */
  expectedNodeDelay(edge: Edge, driver: DriverParams, speedKmh: number): number {
    this.ensureControls();
    // -1 is an edge to turn round on: not on the map, but with the id of one that is.
    const index = this.options.network.edgeIndexOf(edge);
    if (index >= 0 && this.controlled[index] === 0) return 0;
    const speed = speedKmh / 3.6;
    const approach = this.approaches.get(edge.id);
    if (approach) {
      const red = redSeconds(approach);
      const { cycle } = approach.controller;
      // Braking is part of the wait: only getting back to speed comes on top.
      return (red * red) / (2 * cycle) + (red / cycle) * (speed / (2 * meanAccel(driver)));
    }
    const rule = this.rules.get(edge.id);
    if (!rule) return 0;
    return rule.kind === "stop"
      ? STOP_SIGN_S + slowdownSeconds(speed, 0, driver)
      : slowdownSeconds(speed, GIVE_WAY_SPEED, driver);
  }

  /** Seconds a `driver` going at `speedKmh` loses turning from `from` onto `to`. */
  expectedTurnDelay(from: Edge, to: Edge, driver: DriverParams, speedKmh: number): number {
    const speed = speedKmh / 3.6;
    if (to.end === from.start) return U_TURN_S + slowdownSeconds(speed, 0, driver);
    return slowdownSeconds(speed, turnSpeed(bearingDifference(from.bearing, to.bearing)), driver);
  }

  // ─── Observability ──────────────────────────────────────────────────

  /** Every signal controller; empty while the model is off. */
  get signals(): readonly SignalController[] {
    return this.active ? this.ensureControls() : [];
  }

  /** Plan, state and queues of every signal. */
  getSignals(): SignalDTO[] {
    const now = this.options.now();
    return this.signals.map((controller) => ({
      id: controller.id,
      position: controller.position,
      state: signalState(controller, now),
      cycleSeconds: controller.cycle,
      offsetSeconds: controller.offset,
      phases: controller.phases.map(({ start, green, amber }) => ({
        startSeconds: start,
        greenSeconds: green,
        amberSeconds: amber,
      })),
      approaches: controller.approaches.map((approach) => ({
        edgeId: approach.edge.id,
        phase: approach.phase,
        queue: approach.queue,
        maxQueue: this.overall.maxQueues.get(approach) ?? 0,
        roadWidthMeters: roadShapeOf(approach.edge).widthMeters,
      })),
    }));
  }

  /**
   * The signals whose state differs from `shown`, which is brought up to date.
   * Empty while the model is off.
   */
  signalChanges(shown: Map<string, string>): SignalUpdate[] {
    const now = this.options.now();
    const changed: SignalUpdate[] = [];
    for (const controller of this.signals) {
      const state = signalState(controller, now);
      if (shown.get(controller.id) === state) continue;
      shown.set(controller.id, state);
      changed.push([controller.id, state]);
    }
    return changed;
  }

  /** Starts counting into a tally of its own, or goes on with a paused one. */
  startTally(tally = new TrafficTally()): TrafficTally {
    this.tallies.add(tally);
    return tally;
  }

  stopTally(tally: TrafficTally): void {
    if (tally !== this.overall) this.tallies.delete(tally);
  }

  /** The figures of `tally`, or everything since the last reset. */
  getStats(tally: TrafficTally = this.overall): TrafficFlowStats {
    const queues = [...tally.maxQueues].sort(
      ([a, longestA], [b, longestB]) => longestB - longestA || (a.edge.id < b.edge.id ? -1 : 1)
    );
    const round = (value: number) => Math.round(value * 10) / 10;
    return {
      stops: tally.stops,
      signalStops: tally.signalStops,
      signalDelaySeconds: round(tally.signalDelay),
      maxQueue: queues[0]?.[1] ?? 0,
      meanQueued: tally.seconds > 0 ? round(tally.queuedSeconds / tally.seconds) : 0,
      longestQueues: queues.slice(0, LONGEST_QUEUES).map(([approach, maxQueue]) => ({
        signalId: approach.controller.id,
        edgeId: approach.edge.id,
        maxQueue,
      })),
      gridlocksResolved: tally.gridlocks,
    };
  }

  /** Lane positions, front vehicle first, for diagnostics and tests. */
  *occupiedLanes(): Generator<{
    edge: Edge;
    lane: number;
    vehicles: Array<{ id: string; front: number; rear: number }>;
  }> {
    for (const on of this.edgesById.values()) {
      if (on.count === 0) continue;
      for (let lane = 0; lane < on.lanes.length; lane++) {
        const vehicles: Array<{ id: string; front: number; rear: number }> = [];
        for (let fv = on.lanes[lane].first; fv; fv = fv.behind) {
          vehicles.push({ id: fv.vehicle.id, front: fv.x, rear: fv.x - fv.length });
        }
        if (vehicles.length > 0) yield { edge: on.edge, lane, vehicles };
      }
    }
  }
}

/** Whether `behind` can cope with somebody appearing `space` metres ahead of it. */
function fitsAhead(behind: FlowVehicle, space: number, dt: number, impatient: boolean): boolean {
  const braking = impatient ? 0 : behind.speed ** 2 / (2 * behind.driver.decel);
  return space >= HARD_GAP_M + behind.speed * dt + braking;
}

/** Whether a road closure begins between two edges; whoever is inside may drive out. */
function closesAhead(on: FlowEdge, next: FlowEdge): boolean {
  return next.isClosed && !on.isClosed;
}

function isSameEdge(a: Edge, b: Edge): boolean {
  return a === b || a.id === b.id;
}

/** Whether a vehicle can stop at `line` metres without braking hard, or already stands there. */
function canStop(fv: FlowVehicle, line: number): boolean {
  return line + LINE_TOLERANCE_M >= fv.speed ** 2 / (2 * fv.driver.decel);
}

/** Stood long enough, for another vehicle, to be part of a gridlock. */
function isStuck(fv: FlowVehicle, now: number): boolean {
  return (
    fv.inLane &&
    fv.blockedBy !== null &&
    fv.stoppedAt !== null &&
    now - fv.stoppedAt >= GRIDLOCK_S * 1000
  );
}

/**
 * The lane a vehicle takes on `next` coming from lane `lane` of `on`: the same
 * one, or the emptiest where the road widens.
 */
function laneOnto(next: FlowEdge, on: FlowEdge, lane: number): number {
  const count = next.lanes.length;
  if (count === 1) return 0;
  if (count <= on.lanes.length) return Math.min(lane, count - 1);
  let best = lane;
  let bestRoom = -Infinity;
  for (let i = 0; i < count; i++) {
    const { last } = next.lanes[i];
    const room = last ? last.x - last.length : next.length;
    if (room > bestRoom || (room === bestRoom && i === lane)) {
      best = i;
      bestRoom = room;
    }
  }
  return best;
}

const drivers = new Map<VehicleType, DriverParams>();

/** Car-following parameters of a vehicle type; profile rates are km/h per second. */
export function driverOf(type: VehicleType): DriverParams {
  let driver = drivers.get(type);
  if (!driver) {
    const profile = getProfile(type);
    driver = {
      accel: profile.acceleration / 3.6,
      decel: profile.deceleration / 3.6,
      minGap: QUEUE_GAP_M,
      headway: HEADWAY_S,
    };
    drivers.set(type, driver);
  }
  return driver;
}

/** Share of the nominal acceleration a driver averages on the way back to speed. */
const MEAN_ACCEL_SHARE = 0.6;

function meanAccel(driver: DriverParams): number {
  return driver.accel * MEAN_ACCEL_SHARE;
}

/** Seconds lost by slowing from `speed` to `low` and accelerating back. */
export function slowdownSeconds(speed: number, low: number, driver: DriverParams): number {
  if (low >= speed || speed <= 0) return 0;
  const drop = speed - low;
  return ((drop * drop) / (2 * speed)) * (1 / meanAccel(driver) + 1 / driver.decel);
}
