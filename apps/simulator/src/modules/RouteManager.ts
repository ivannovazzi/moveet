import type { StandingReason } from "@moveet/shared-types";
import type {
  Vehicle,
  Edge,
  Node,
  Route,
  Direction,
  DirectionResult,
  Waypoint,
  MultiStopRoute,
  Incident,
  StartOptions,
  VehicleEtaUpdate,
  VehicleType,
} from "../types";
import type { RoadNetwork } from "./RoadNetwork";
import type { VehicleRegistry } from "./VehicleRegistry";
import type { TrafficManager } from "./TrafficManager";
import { EventEmitter } from "events";
import * as utils from "../utils/helpers";
import { serializeRoute } from "../utils/serializer";
import { getProfile, FOLLOWING_DISTANCE_BY_SIZE } from "../utils/vehicleProfiles";
import { rng, type Rng } from "../utils/rng";
import { createThrottledLog } from "../utils/throttledLog";
import logger from "../utils/logger";
import { setUnroutedVehicles } from "../metrics";
import { config } from "../utils/config";
import { HEAT_ZONE_DEFAULTS, MAX_STOP_SNAP_KM } from "../constants";
import {
  RouteRequestCancelledError,
  type RoutePriority,
  type RouteRequestOptions,
} from "./PathfindingPool";
import type { TraversalRecorder } from "./speedprofiles/TraversalRecorder";
import { driverOf, type TrafficFlow } from "./traffic/TrafficFlow";
import {
  freeFlowSeconds,
  priceRoute,
  remainingEtaSeconds,
  type EtaBreakdown,
  type EtaPricingInputs,
  type RoutePricing,
} from "./eta";

/** Slower than this a vehicle stands: the last centimetres in a queue take it long, km/h. */
const STANDING_KMH = 0.5;

/**
 * After the first "vehicle still unrouted" warning is logged for a vehicle,
 * repeat warnings are only logged every Nth retry so a vehicle stuck with no
 * reachable destination doesn't flood the logs. Mirrors GameLoop's
 * FAILURE_LOG_SAMPLE_RATE pattern.
 */
export const UNROUTED_LOG_SAMPLE_RATE = 100;

/**
 * Intensity that `options.heatZoneSpeedFactor` is defined AT — the "typical"
 * zone. A zone at exactly this intensity is slowed by exactly the configured
 * factor, which is what keeps intensity scaling from being a stealth global
 * speed change: only zones that are hotter/cooler than typical move.
 *
 * It is `HEAT_ZONE_DEFAULTS.DEFAULT_INTENSITY` (0.6) rather than a fresh
 * number, for two reasons: it is the intensity a zone gets when a caller
 * creates one without specifying (so it is literally "a zone, unqualified"),
 * and it sits near the middle of the generated range
 * (`MIN_INTENSITY` 0.3 … `MAX_INTENSITY` 1.0), so a seeded fleet's average
 * heat-zone penalty stays where it is today.
 */
export const HEAT_ZONE_NEUTRAL_INTENSITY = HEAT_ZONE_DEFAULTS.DEFAULT_INTENSITY;

/**
 * Maps a heat zone's current intensity onto a speed multiplier.
 *
 *   factor(i) = baseFactor ^ (clamp(i, 0, 1) / NEUTRAL)
 *
 * Properties this shape was chosen for:
 * - `i === NEUTRAL` reproduces `baseFactor` EXACTLY, so nothing changes for a
 *   typical zone (no stealth global slowdown).
 * - Monotonic: hotter zone → strictly lower factor. A 0.9 zone slows more than
 *   a 0.3 zone, which is the whole point of the issue.
 * - Intrinsically bounded in (0, 1] for any `baseFactor` in (0, 1], so an
 *   intensity above neutral can never drive the factor negative or to a hard
 *   zero. A linear `1 - penalty * i / NEUTRAL` mapping can, and a zero
 *   effective max speed is a deadlock: the vehicle stops, and a stopped
 *   vehicle can never leave the zone that stopped it.
 * - `i === 0` yields 1 (no penalty), the correct limit for a zone with no heat.
 *
 * @param baseFactor - `options.heatZoneSpeedFactor`, the configured penalty at neutral intensity.
 * @param intensity - The zone's current intensity, or null when unknown
 *        (legacy or injected zones with no intensity). Unknown deliberately
 *        returns `baseFactor` unchanged — today's behaviour — rather than
 *        guessing zero or maximum penalty.
 */
export function heatZoneSpeedFactorFor(baseFactor: number, intensity: number | null): number {
  if (intensity === null || !Number.isFinite(intensity)) return baseFactor;
  const clamped = Math.min(1, Math.max(0, intensity));
  return Math.min(1, baseFactor ** (clamped / HEAT_ZONE_NEUTRAL_INTENSITY));
}

/** What is wrong with a stop {@link RoadNetwork.findStopNode} has no node for. */
export const CUT_OFF_STOP = `is cut off from the main road network: no connected road within ${MAX_STOP_SNAP_KM * 1000} m`;

/** Error of a route search whose vehicle was relocated or replaced before it landed. */
export const STALE_ROUTE_ERROR = "Vehicle was relocated or replaced while its route was found";

/** Error of a route search withdrawn because the vehicle was given a newer one. */
export const SUPERSEDED_ROUTE_ERROR = "Superseded by a newer route request for this vehicle";

/**
 * Searches made for one new route before giving up because the vehicle keeps
 * driving out from under them.
 */
const MAX_ONWARD_SEARCHES = 3;

/** Draws for a random destination that no closed road cuts off, before any will do. */
const MAX_DESTINATION_DRAWS = 5;

/** Limit on the growing retry wait of a cut-off vehicle: 64 times the usual one. */
const MAX_RETRY_DOUBLINGS = 6;

/** Simulated ms between searches for a way round for a vehicle standing at a closed road. */
const WAY_ROUND_RETRY_MS = 60_000;

/**
 * Simulated ms a route search may take before the simulation waits for it. A
 * driver knows where to go next; one without a route drives about at random and,
 * after some minutes, ends up at the edge of the map or in a dead end.
 */
const MAX_SEARCH_MS = 10_000;

/** What came of the routes asked for since the last reset. */
export interface RoutingStats {
  /** Routes asked for, by anyone. */
  requested: number;
  /** Asked for and found. */
  routed: number;
  /** No road connects the two points (or the vehicle may not use it). */
  noRoute: number;
  /** Withdrawn because the vehicle got a newer request, a relocation or a reset. */
  superseded: number;
  /** The search itself failed: a crashed or stuck worker, no worker at all. */
  failed: number;
  /** Message of the latest failure. */
  lastError?: string;
}

const noRouting = (): RoutingStats => ({
  requested: 0,
  routed: 0,
  noRoute: 0,
  superseded: 0,
  failed: 0,
});

export interface RouteManagerOptions {
  /** Source of every random choice made here. Default: the ambient one. */
  random?: Rng;
  /** Clock behind dwell and retry times. See {@link RouteManager.setTimeSource}. */
  now?: () => number;
  /** Ms a vehicle without a route waits before asking again. */
  pathfindCooldownMs?: number;
  /** Told how many vehicles are waiting for a route. Default: the Prometheus gauge. */
  onUnroutedCount?: (count: number) => void;
  /**
   * What a vehicle without anything to do does: `roam` (default) drives to
   * random places, `hold` stays where its last trip ended.
   */
  idleVehicles?: "roam" | "hold";
}

/**
 * The one route search a vehicle has under way. A newer request replaces it, so
 * a vehicle never has two answers racing to be applied.
 */
interface RouteTicket {
  vehicle: Vehicle;
  /** The vehicle's {@link RouteManager.routeGeneration} when it was asked for. */
  generation: number;
  priority: RoutePriority;
  abort: AbortController;
  /** Incidents known when it was asked for; later ones may lie on the answer. */
  incidentSeq: number;
  /** Answers that came too late: the vehicle had driven past where they start. */
  misses: number;
  /** When it was asked for, on the {@link RouteManager.now} clock. */
  askedAt: number;
}

/** A found route and where on it the vehicle is. */
interface FoundRoute {
  route: Route;
  /** The node the search started at. */
  from: Node;
  /** The edge whose turn onto the route is charged, if the vehicle was driving. */
  arrival?: Edge;
  /** Index of the edge the vehicle is on; -1 when the route starts at that edge's end. */
  edgeIndex: number;
}

/** Whether the vehicle is part-way along an edge, not standing at either end of it. */
function isBetweenNodes({ progress }: Vehicle): boolean {
  return progress > 0 && progress < 1;
}

/** The node a vehicle's next route starts at. */
function departureNode({ progress, currentEdge }: Vehicle): Node {
  return progress === 0 ? currentEdge.start : currentEdge.end;
}

/**
 * Where a vehicle joins a route that starts at `from` without being moved, or
 * null when it cannot. An empty route leads to `from` itself: a vehicle still on
 * its way there finishes its edge.
 */
function joinRoute(
  vehicle: Vehicle,
  route: Route,
  from: Node
): { route: Route; edgeIndex: number } | null {
  const { currentEdge, progress } = vehicle;
  if (progress === 0 && from.id === currentEdge.start.id) {
    return { route, edgeIndex: route.edges.length > 0 ? 0 : -1 };
  }
  if (from.id === currentEdge.end.id) {
    if (route.edges.length > 0 || progress >= 1) return { route, edgeIndex: -1 };
    return { route: { edges: [currentEdge], distance: currentEdge.distance }, edgeIndex: 0 };
  }
  const edgeIndex = route.edges.findIndex((edge) => utils.isSameWay(edge, currentEdge));
  return edgeIndex === -1 ? null : { route, edgeIndex };
}

/**
 * Manages route/waypoint tracking, pathfinding, and route-based movement.
 * Emits: 'direction', 'waypoint:reached', 'route:completed', 'vehicle:rerouted'
 */
export class RouteManager extends EventEmitter {
  private routes: Map<string, Route> = new Map();
  private waypointRoutes: Map<string, MultiStopRoute> = new Map();
  private lastPathfindAttempt: Map<string, number> = new Map();
  private readonly pathfindCooldownMs: number;
  /** Consecutive pathfind-retry count per vehicle, cleared once a route is set. */
  private unroutedAttempts: Map<string, number> = new Map();
  /**
   * Per-vehicle count of routes dropped out from under the vehicle (a
   * relocation). A route search captures it when it starts and is discarded
   * if it changed by the time the search lands, so a slow search for the old
   * position cannot pull the vehicle back there.
   */
  private routeGenerations: Map<string, number> = new Map();

  /**
   * Per-vehicle route pricing (see `modules/eta.ts`), computed once at
   * {@link setRouteFor} and read by every ETA consumer: the `direction` event,
   * the per-tick live ETA on the wire, and `getDirections`.
   *
   * Cached rather than recomputed because a live ETA is read once per vehicle
   * per tick, and repricing a long route on every tick would be O(edges) work
   * in the hot path for a number that only changes when the route or the
   * network's state does. `arrivalEdge` is kept so a reprice (weather moved)
   * charges the same first turn the original pricing did.
   */
  private routePricing: Map<
    string,
    {
      pricing: RoutePricing;
      arrivalEdge?: Edge;
      /**
       * Index into the route of the edge the vehicle was on when it was given the
       * route, or -1. It stays on that edge until `vehicle.edgeIndex` is known, so
       * the route has to be searched for it only once.
       */
      givenAt: number;
    }
  > = new Map();

  /** The latest {@link pricingInputs} by vehicle type, and what they were made from. */
  private readonly inputs = new Map<
    VehicleType,
    { flow: TrafficFlow | null; inputs: EtaPricingInputs }
  >();

  /** The route search each vehicle has under way, if any. The oldest one comes first. */
  private tickets: Map<string, RouteTicket> = new Map();
  /** Settled once no search takes too long any more; see {@link searchesOverdue}. */
  private caughtUp: { promise: Promise<void>; resolve: () => void } | null = null;
  /** Vehicles standing still until the search they kept outrunning lands. */
  private waiting: Map<string, RouteTicket> = new Map();

  /** Incidents in force, by id, with the order they were announced in. */
  private activeIncidents: Map<string, { seq: number; edgeIds: Set<string> }> = new Map();
  private incidentSeq = 0;
  /** Routes to a destination picked at random, which may be given up for another. */
  private readonly wanderRoutes = new WeakSet<Route>();
  /** {@link incidentSeq} when a vehicle's multi-stop trip was planned. */
  private tripPlannedAt: Map<string, number> = new Map();

  private stats: RoutingStats = noRouting();
  private readonly random: Rng;
  private readonly onUnroutedCount: (count: number) => void;
  private readonly holdIdle: boolean;
  private readonly warnRouting = createThrottledLog((message) => logger.warn(message));

  /**
   * Clock behind dwell deadlines (`vehicle.dwellUntil`) and the pathfind-retry
   * cooldown — the two pieces of movement bookkeeping measured in absolute time
   * rather than in the `deltaMs` the caller passes. `VehicleManager` passes the
   * simulation's timeline, live and headless: a dwell of 30 s is 30 simulated
   * seconds whatever the speed multiplier. Wall time when nothing is passed.
   */
  private now: () => number;

  /**
   * Learned-speed-profile `sim` source (see `speedprofiles/TraversalRecorder`),
   * or null when that source is off — the movement hot path then pays one null
   * check per edge transition.
   */
  private traversals: TraversalRecorder | null = null;

  /** The realistic traffic model; vehicles drive by it while it is enabled. */
  private flow: TrafficFlow | null = null;
  private flowChanges = 0;
  /** How fast each driver currently likes to go, relative to the road's speed. */
  private readonly tempers: WeakMap<Vehicle, number> = new WeakMap();

  constructor(
    private network: RoadNetwork,
    private registry: VehicleRegistry,
    private traffic: TrafficManager,
    options: RouteManagerOptions = {}
  ) {
    super();
    this.random = options.random ?? { next: rng };
    this.now = options.now ?? (() => Date.now());
    this.pathfindCooldownMs = options.pathfindCooldownMs ?? config.pathfindCooldownMs;
    this.onUnroutedCount = options.onUnroutedCount ?? ((count) => setUnroutedVehicles(count));
    this.holdIdle = options.idleVehicles === "hold";
  }

  /** Replaces the dwell clock. See {@link now}. */
  setTimeSource(now: () => number): void {
    this.now = now;
  }

  /**
   * The movement clock's current time. Other per-vehicle timing (device faults,
   * conditions) reads it so every timer in a run agrees on what "now" is.
   */
  currentTime(): number {
    return this.now();
  }

  /**
   * Forgets a vehicle's route and any multi-stop trip, e.g. because it was
   * relocated and the old route no longer starts where it is.
   */
  dropRoute(vehicleId: string): void {
    const vehicle = this.registry.get(vehicleId);
    if (vehicle) {
      this.clearWaypointState(vehicle);
      vehicle.edgeIndex = undefined;
    }
    this.deleteRoute(vehicleId);
    this.routeGenerations.set(vehicleId, this.routeGeneration(vehicleId) + 1);
    // After the bump, so whoever is waiting sees the route as stale.
    const ticket = this.tickets.get(vehicleId);
    this.tickets.delete(vehicleId);
    ticket?.abort.abort();
  }

  /** Bumped by {@link dropRoute}; see {@link isStale}. */
  routeGeneration(vehicleId: string): number {
    return this.routeGenerations.get(vehicleId) ?? 0;
  }

  /**
   * True when a route search started for `vehicle` at `generation` must not be
   * applied: the vehicle was replaced (a reset re-created the roster under the
   * same ids) or its route was dropped since (a relocation).
   */
  isStale(vehicleId: string, vehicle: Vehicle, generation: number): boolean {
    return (
      this.registry.get(vehicleId) !== vehicle || this.routeGeneration(vehicleId) !== generation
    );
  }

  /** Installs (or removes) the traversal recorder that feeds learned speed profiles. */
  setTraversalRecorder(recorder: TraversalRecorder | null): void {
    this.traversals = recorder;
  }

  /** Installs the realistic traffic model. */
  setTrafficFlow(flow: TrafficFlow): void {
    this.flow = flow;
    this.flowChanges++;
  }

  /** The realistic traffic model, or null while vehicles drive by the simple one. */
  private get activeFlow(): TrafficFlow | null {
    return this.flow?.enabled ? this.flow : null;
  }

  // ─── Route getters ────────────────────────────────────────────────

  getRoute(vehicleId: string): Route | undefined {
    return this.routes.get(vehicleId);
  }

  setRoute(vehicleId: string, route: Route): void {
    this.setRouteFor(vehicleId, route);
  }

  deleteRoute(vehicleId: string): void {
    this.routes.delete(vehicleId);
    this.routePricing.delete(vehicleId);
  }

  /** Single chokepoint for assigning a vehicle's active route. */
  private setRouteFor(vehicleId: string, route: Route, arrivalEdge?: Edge): void {
    this.routes.set(vehicleId, route);
    if (this.unroutedAttempts.delete(vehicleId)) this.publishUnroutedCount();
    const currentEdge = this.registry.get(vehicleId)?.currentEdge;
    this.routePricing.set(vehicleId, {
      pricing: this.price(vehicleId, route, arrivalEdge),
      arrivalEdge,
      givenAt: currentEdge
        ? route.edges.findIndex((edge) => utils.isSameWay(edge, currentEdge))
        : -1,
    });
  }

  /**
   * Prices a route with the vehicle's profile cap and the network's current
   * learned speeds, turn costs and weather factor. See `modules/eta.ts`.
   */
  private price(vehicleId: string, route: Route, arrivalEdge?: Edge): RoutePricing {
    const vehicle = this.registry.get(vehicleId);
    const profile = getProfile(vehicle?.type ?? "car");
    return priceRoute(
      route.edges,
      this.pricingInputs(profile.maxSpeed, vehicle?.type ?? "car"),
      arrivalEdge
    );
  }

  /**
   * What {@link priceRoute} needs from the network, as of now. One object for all
   * vehicles of a type until something in it changes, since every price keeps its own.
   */
  private pricingInputs(profileMaxSpeed: number, type: VehicleType): EtaPricingInputs {
    const { network, activeFlow: flow, trafficVersion } = this;
    const { speedProfileVersion, incidentVersion } = network;
    const weatherFactor = network.getWeatherFactor();
    const known = this.inputs.get(type);
    if (
      known?.flow === flow &&
      known.inputs.trafficVersion === trafficVersion &&
      known.inputs.speedProfileVersion === speedProfileVersion &&
      known.inputs.incidentVersion === incidentVersion &&
      known.inputs.weatherFactor === weatherFactor
    ) {
      return known.inputs;
    }
    const driver = driverOf(type);
    const inputs: EtaPricingInputs = {
      ...(flow && {
        traffic: {
          nodeDelaySeconds: (edge: Edge, speed: number) =>
            flow.expectedNodeDelay(edge, driver, speed),
          turnDelaySeconds: (from: Edge, to: Edge, speed: number) =>
            flow.expectedTurnDelay(from, to, driver, speed),
          backgroundFactor: (edge: Edge) =>
            this.traffic.getBackgroundFactor(edge.highway) * this.nightFactor(edge),
        },
      }),
      trafficVersion,
      learnedSpeedKmh: (edge) => network.learnedSpeedKmh(edge),
      speedProfileVersion,
      turnCostHours: (from, to) => network.turnCostHours(from, to),
      weatherFactor,
      profileMaxSpeed,
      incidentFactor: (edge) => network.incidentSpeedFactor(edge.id),
      incidentVersion,
    };
    this.inputs.set(type, { flow, inputs });
    return inputs;
  }

  /** Changes when the traffic model behind an ETA does: 0 for the simple one. */
  private get trafficVersion(): number {
    return this.activeFlow ? this.flowChanges + this.traffic.backgroundVersion : 0;
  }

  /**
   * The vehicle's cached route pricing, repriced if the weather factor or the
   * incidents have changed since it was computed.
   *
   * Those are the pricing inputs that change under a route that is already
   * assigned (a learned-profile refresh flushes the route cache and reroutes
   * follow). Repricing is O(edges) but only runs when one of them actually
   * moved, not per tick. A new or cleared incident leaves the price of every route
   * that does not lead over it as it was.
   */
  private pricingFor(vehicleId: string): RoutePricing | undefined {
    const entry = this.routePricing.get(vehicleId);
    if (!entry) return undefined;
    const { pricing } = entry;
    const { network } = this;
    const incidentVersion = network.incidentVersion ?? 0;
    const isSameTraffic =
      pricing.pricedAtWeatherFactor === network.getWeatherFactor() &&
      pricing.pricedAtTrafficVersion === this.trafficVersion;
    if (isSameTraffic && pricing.pricedAtIncidentVersion === incidentVersion) return pricing;
    const route = this.routes.get(vehicleId);
    if (!route || route.edges.length === 0) return pricing;
    if (
      isSameTraffic &&
      pricing.pricedAtSpeedProfileVersion === network.speedProfileVersion &&
      !route.edges.some((edge) => network.incidentsChangedOn(edge, pricing.pricedAtIncidentVersion))
    ) {
      pricing.pricedAtIncidentVersion = incidentVersion;
      return pricing;
    }
    entry.pricing = this.price(vehicleId, route, entry.arrivalEdge);
    return entry.pricing;
  }

  /**
   * Seconds until the vehicle reaches the end of its active route, from where
   * it is on that route right now. `undefined` when it has no route or has not
   * been placed on one yet — a gap the UI renders as "no ETA", never a
   * fabricated number.
   *
   * This is what goes on the wire every tick ({@link VehicleDTO.etaSeconds}).
   * It falls monotonically as the vehicle drives, and is independent of
   * `vehicle.speed`: a turn slowdown costs the seconds it actually costs on
   * the edge it happens on, instead of rescaling the whole remaining route.
   */
  etaSecondsFor(vehicle: Vehicle): number | undefined {
    const pricing = this.pricingFor(vehicle.id);
    if (!pricing) return undefined;
    const edgeIndex = this.routeEdgeIndex(vehicle);
    // Assigned but not yet ON the route: a route set from the end of the
    // current edge only reaches `edges[0]` at the next edge transition, which
    // can be a minute away on a long edge. The honest answer for that window is
    // the whole route — the trip has not started, not "no ETA".
    if (edgeIndex < 0) return pricing.totalSeconds;
    return remainingEtaSeconds(pricing, edgeIndex, vehicle.progress ?? 0);
  }

  /** Why the vehicle stands still, or `undefined` while it drives. */
  standingReason(vehicle: Vehicle): StandingReason | undefined {
    if (vehicle.speed >= STANDING_KMH) return undefined;
    if (vehicle.dwellUntil) return "destination";
    const hasRoute = this.routes.has(vehicle.id);
    if (this.waiting.has(vehicle.id) || (!hasRoute && this.holdIdle)) return "no_route";
    return (
      this.activeFlow?.heldBy(vehicle) ?? (hasRoute || vehicle.speed > 0 ? undefined : "no_route")
    );
  }

  /** Where a vehicle's ETA seconds go, for the active route. */
  etaBreakdownFor(vehicleId: string): EtaBreakdown | undefined {
    return this.pricingFor(vehicleId)?.breakdown;
  }

  /**
   * The vehicle's index into its route's edges, or -1 when it is not on the
   * route yet. `vehicle.edgeIndex` is -1 in the window between a route being
   * assigned and the vehicle being placed on its first edge, so fall back to
   * where its edge was on the route when it was given it. That is -1 as well for
   * a route that starts at the END of the current edge, which is exactly the
   * not-started-yet case {@link etaSecondsFor} translates into "the whole route".
   */
  private routeEdgeIndex(vehicle: Vehicle): number {
    if (vehicle.edgeIndex !== undefined && vehicle.edgeIndex >= 0) return vehicle.edgeIndex;
    return this.routePricing.get(vehicle.id)?.givenAt ?? -1;
  }

  hasRoute(vehicleId: string): boolean {
    return this.routes.has(vehicleId);
  }

  /** Hands over the edges after the vehicle's own on its route, until `take` returns false. */
  edgesAhead(vehicle: Vehicle, take: (edge: Edge) => boolean): void {
    const edges = this.routes.get(vehicle.id)?.edges;
    if (!edges) return;
    let i = this.routeEdgeIndex(vehicle) + 1;
    while (i < edges.length && take(edges[i])) i++;
  }

  /** Every active route. Without `edges`, each route's list of them is empty. */
  getDirections(options?: { edges?: boolean }): Direction[] {
    return [...this.eachDirection(options)];
  }

  /**
   * The routes of {@link getDirections} one at a time, each as it is when it is
   * asked for: time may pass between them, and a trip that ended is left out.
   */
  *eachDirection({ edges = true }: { edges?: boolean } = {}): Generator<Direction, void> {
    for (const id of [...this.routes.keys()]) {
      const route = this.routes.get(id);
      const vehicle = this.registry.get(id);
      if (!route || !vehicle) continue;
      const direction: Direction = {
        vehicleId: id,
        route: edges ? serializeRoute(route) : { edges: [], distance: route.distance },
        // Remaining, not whole-route: this snapshot describes routes already in
        // flight, so the useful number is the time still to run.
        eta: this.etaSecondsFor(vehicle),
        etaBreakdown: this.etaBreakdownFor(id),
      };
      if (vehicle.waypoints) {
        direction.waypoints = vehicle.waypoints;
        direction.currentWaypointIndex = vehicle.currentWaypointIndex;
      }
      yield direction;
    }
  }

  /**
   * One vehicle's route as its `direction` event announced it: the whole trip,
   * where {@link getDirections} has the leg being driven, and the ETA of all of it.
   */
  getDirection(vehicleId: string): Direction | undefined {
    const route = this.routes.get(vehicleId);
    const pricing = this.pricingFor(vehicleId);
    if (!route || !pricing) return undefined;
    const { waypoints, currentWaypointIndex } = this.registry.get(vehicleId) ?? {};
    const trip = this.waypointRoutes.get(vehicleId);
    if (!trip || !waypoints || currentWaypointIndex === undefined) {
      return {
        vehicleId,
        route: serializeRoute(route),
        eta: pricing.totalSeconds,
        etaBreakdown: pricing.breakdown,
      };
    }

    // A reroute replaces the active route, not the leg it was planned as.
    const legs = trip.legs.map((leg, i) => (i === currentWaypointIndex ? route : leg));
    const whole: Route = {
      edges: legs.flatMap((leg) => leg.edges),
      distance: legs.reduce((sum, leg) => sum + leg.distance, 0),
    };
    const { totalSeconds, breakdown } = this.price(vehicleId, whole);
    return {
      vehicleId,
      route: serializeRoute(whole),
      eta: totalSeconds,
      etaBreakdown: breakdown,
      waypoints,
      currentWaypointIndex,
    };
  }

  /**
   * Seconds from where a vehicle is to the end of its trip, all stops included,
   * if the roads were empty.
   */
  freeFlowSecondsToGo(vehicleId: string): number {
    const vehicle = this.registry.get(vehicleId);
    const route = this.routes.get(vehicleId);
    if (!vehicle || !route || route.edges.length === 0) return 0;
    const { currentEdge, progress } = vehicle;
    const { maxSpeed } = getProfile(vehicle.type);
    const legs = (vehicle.waypoints && this.waypointRoutes.get(vehicleId)?.legs) || [route];
    // A route starts at the end of the road the vehicle is on, or with that road.
    const toRoute = route.edges[0].start.id === currentEdge.start.id ? 0 : 1;
    return (
      (toRoute - progress) * freeFlowSeconds([currentEdge], maxSpeed) +
      legs.reduce((sum, leg) => sum + freeFlowSeconds(leg.edges, maxSpeed), 0)
    );
  }

  /**
   * Every routed vehicle's whole-route ETA and breakdown, repriced at the
   * network's current state.
   *
   * Broadcast on the `eta` channel when the weather factor moves (see
   * `setup/eventWiring`). Deliberately not the route: re-sending every route to
   * correct a number would dwarf the correction, and the route has not changed.
   */
  getEtaUpdates(): VehicleEtaUpdate[] {
    const updates: VehicleEtaUpdate[] = [];
    for (const vehicleId of this.routes.keys()) {
      const pricing = this.pricingFor(vehicleId);
      if (!pricing) continue;
      updates.push({
        vehicleId,
        eta: pricing.totalSeconds,
        etaBreakdown: pricing.breakdown,
      });
    }
    return updates;
  }

  // ─── Random destination ───────────────────────────────────────────

  private pickDestination(): Node {
    let node = this.drawDestination();
    if (this.activeIncidents.size === 0) return node;
    for (let i = 1; i < MAX_DESTINATION_DRAWS && this.network.isCutOffByClosure(node); i++) {
      node = this.drawDestination();
    }
    return node;
  }

  private drawDestination(): Node {
    if (this.random.next() < 0.6) {
      const poiNode = this.network.getRandomPOINode(this.random);
      if (poiNode) return poiNode;
    }
    return this.network.getRandomNode(this.random);
  }

  setRandomDestination(vehicleId: string): void {
    if (this.holdIdle) return;
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) return;
    const ticket = this.claim(vehicle, "wander");
    if (!ticket) return;

    this.searchOnward(ticket, this.pickDestination())
      .then((found) => {
        if (!found) return;
        // Same reasoning as findAndSetRoutes: a wander destination replaces a
        // multi-stop route, so its legs must not outlive it.
        this.clearWaypointState(vehicle);
        // Routed from the end of the current edge, so that edge is the
        // arrival edge and its turn onto the route is charged.
        this.setRouteFor(vehicleId, found.route, found.arrival);
        this.wanderRoutes.add(found.route);
        vehicle.edgeIndex = found.edgeIndex;
        this.emit("direction", {
          vehicleId,
          route: serializeRoute(found.route),
          eta: this.pricingFor(vehicleId)?.totalSeconds,
          etaBreakdown: this.etaBreakdownFor(vehicleId),
          reason: "random",
        });
        // Released first: this search must not stand in the way of the next one.
        this.release(ticket);
        this.avoidNewIncidents(vehicleId, ticket.incidentSeq);
      })
      .catch((error) => this.reportSearchFailure(vehicleId, error))
      .finally(() => this.release(ticket));
  }

  // ─── Route searches ───────────────────────────────────────────────

  /**
   * Makes a new route search THE one for this vehicle, withdrawing the one it
   * replaces. Returns null when the one under way should stand instead: nothing
   * but another dispatch replaces a dispatch, and an idle vehicle already
   * waiting for somewhere to go keeps its place in the queue.
   */
  private claim(vehicle: Vehicle, priority: RoutePriority): RouteTicket | null {
    const current = this.tickets.get(vehicle.id);
    if (current && this.holds(current)) {
      if (current.priority === "dispatch" && priority !== "dispatch") return null;
      if (current.priority === "wander" && priority === "wander") return null;
    }
    const ticket: RouteTicket = {
      vehicle,
      generation: this.routeGeneration(vehicle.id),
      priority,
      abort: new AbortController(),
      incidentSeq: this.incidentSeq,
      misses: 0,
      askedAt: this.now(),
    };
    // Deleted first, so that it goes to the end.
    this.tickets.delete(vehicle.id);
    this.tickets.set(vehicle.id, ticket);
    current?.abort.abort();
    return ticket;
  }

  /** Whether the search's answer may still be applied. */
  private holds(ticket: RouteTicket): boolean {
    const { vehicle } = ticket;
    return (
      this.tickets.get(vehicle.id) === ticket &&
      !this.isStale(vehicle.id, vehicle, ticket.generation)
    );
  }

  private release(ticket: RouteTicket): void {
    if (this.tickets.get(ticket.vehicle.id) === ticket) this.tickets.delete(ticket.vehicle.id);
    if (this.caughtUp && !this.isSearchOverdue()) {
      this.caughtUp.resolve();
      this.caughtUp = null;
    }
  }

  private isSearchOverdue(): boolean {
    for (const { askedAt } of this.tickets.values()) return this.now() - askedAt >= MAX_SEARCH_MS;
    return false;
  }

  /**
   * Searches run in real time. At a high clock speed an answer can take many
   * simulated minutes, if time does not wait for it. This resolves once every
   * search asked for too long ago has its answer; null when there is none.
   */
  searchesOverdue(): Promise<void> | null {
    if (!this.isSearchOverdue()) return null;
    if (!this.caughtUp) {
      let resolve = () => {};
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      this.caughtUp = { promise, resolve };
    }
    return this.caughtUp.promise;
  }

  /** Withdraws a reroute under way: the route it was meant to replace is over. */
  private withdrawReroute(vehicleId: string): void {
    const ticket = this.tickets.get(vehicleId);
    if (ticket?.priority !== "reroute") return;
    this.release(ticket);
    ticket.abort.abort();
  }

  /**
   * Ends a dispatch that produced no route. The vehicle keeps the one it had,
   * so any reroute the dispatch pushed aside or held off is due after all.
   */
  private abandonDispatch(ticket: RouteTicket): void {
    this.release(ticket);
    this.avoidNewIncidents(ticket.vehicle.id, 0);
  }

  /** Runs one request for a route and counts what came of it. */
  private async counted(search: () => Promise<Route | null>): Promise<Route | null> {
    this.stats.requested++;
    try {
      const route = await search();
      if (route) this.stats.routed++;
      else this.stats.noRoute++;
      return route;
    } catch (error) {
      if (error instanceof RouteRequestCancelledError) {
        this.stats.superseded++;
      } else {
        this.stats.failed++;
        this.stats.lastError = error instanceof Error ? error.message : String(error);
      }
      throw error;
    }
  }

  /** What came of every route asked for since the last reset. */
  getRoutingStats(): RoutingStats {
    return { ...this.stats };
  }

  /** Vehicles driving around without a route because none has been found for them yet. */
  getUnroutedVehicleIds(): string[] {
    return [...this.unroutedAttempts.keys()].filter((id) => this.registry.has(id));
  }

  /** Logs a failed background search; a withdrawn one is not a failure. */
  private reportSearchFailure(vehicleId: string, error: unknown): void {
    if (error instanceof RouteRequestCancelledError) return;
    const message = error instanceof Error ? error.message : String(error);
    this.warnRouting(`Pathfinding failed for vehicle ${vehicleId}: ${message}`);
  }

  /** The result of a dispatch whose search did not complete. */
  private failedSearch(ticket: RouteTicket, error?: unknown): DirectionResult {
    const { vehicle, generation } = ticket;
    let message: string;
    if (this.isStale(vehicle.id, vehicle, generation)) {
      message = STALE_ROUTE_ERROR;
    } else if (error === undefined || error instanceof RouteRequestCancelledError) {
      message = SUPERSEDED_ROUTE_ERROR;
    } else {
      this.reportSearchFailure(vehicle.id, error);
      message = error instanceof Error ? error.message : String(error);
    }
    return { vehicleId: vehicle.id, status: "error", error: message };
  }

  /**
   * Finds a route to `destination` for a vehicle that keeps driving meanwhile.
   *
   * The search starts at the end of the edge the vehicle is on. By the time it
   * lands the vehicle may have moved on: if it is on the found route anyway it
   * joins it there, otherwise the search is made again from where it is now.
   * Applying it regardless would jump the vehicle back to the old edge's end.
   * Null when there is no route or the search is no longer wanted.
   */
  private async searchOnward(ticket: RouteTicket, destination: Node): Promise<FoundRoute | null> {
    const { vehicle } = ticket;
    const { restrictedHighways } = getProfile(vehicle.type);
    for (let attempt = 0; attempt < MAX_ONWARD_SEARCHES; attempt++) {
      const arrival = vehicle.currentEdge;
      ticket.incidentSeq = this.incidentSeq;
      const route = await this.counted(() =>
        this.routeFromEdge(arrival, destination, restrictedHighways, {
          // It has waited its turn already; do not send it to the back.
          priority: attempt > 0 ? "reroute" : ticket.priority,
          signal: ticket.abort.signal,
        })
      );
      if (!route || !this.holds(ticket)) return null;
      const { currentEdge } = vehicle;
      const from = arrival.end;
      if (currentEdge.end.id === from.id) return { route, from, arrival, edgeIndex: -1 };
      const edgeIndex = route.edges.findIndex((edge) => utils.isSameWay(edge, currentEdge));
      if (edgeIndex !== -1) return { route, from, arrival, edgeIndex };
    }
    return null;
  }

  /**
   * Finds the route a dispatched vehicle takes to `destination`, picked up
   * wherever the vehicle is when it lands (see {@link searchOnward}). A dispatch
   * has to be carried out, so a vehicle that outruns every search stands still
   * for the last one instead of giving up.
   *
   * @param alongside Settles once the rest of the trip is known. The vehicle
   *   drives on until then, so only its position after that counts.
   * @returns Null when no road leads there or the search is no longer wanted.
   */
  private async searchDispatch(
    ticket: RouteTicket,
    start: Node,
    destination: Node,
    alongside?: () => Promise<unknown>
  ): Promise<FoundRoute | null> {
    const { vehicle } = ticket;
    const { restrictedHighways } = getProfile(vehicle.type);
    let from = start;
    try {
      while (true) {
        // A vehicle standing at a junction may leave it by any road.
        const arrival = isBetweenNodes(vehicle) ? vehicle.currentEdge : undefined;
        const request: RouteRequestOptions = {
          priority: "dispatch",
          signal: ticket.abort.signal,
        };
        ticket.incidentSeq = this.incidentSeq;
        const route = await this.counted(() =>
          arrival
            ? this.routeFromEdge(arrival, destination, restrictedHighways, request)
            : this.network.findRouteAsync(from, destination, restrictedHighways, undefined, request)
        );
        await alongside?.();
        if (!route || !this.holds(ticket)) return null;
        const joined = joinRoute(vehicle, route, from);
        if (joined) return { ...joined, from, arrival };

        if (++ticket.misses >= MAX_ONWARD_SEARCHES) this.waiting.set(vehicle.id, ticket);
        from = departureNode(vehicle);
      }
    } finally {
      if (this.waiting.get(vehicle.id) === ticket) this.waiting.delete(vehicle.id);
    }
  }

  /**
   * Puts the vehicle on a route found for it, without moving it: either it is on
   * the route already or drives onto it at the end of its edge, or it stands at
   * the junction the route starts from and turns into the route's first edge.
   */
  private takeRoute(vehicle: Vehicle, edges: Edge[], edgeIndex: number): void {
    vehicle.edgeIndex = edgeIndex;
    const edge = edges[edgeIndex];
    if (!edge || utils.isSameWay(edge, vehicle.currentEdge)) return;
    const previousEdgeId = vehicle.currentEdge.id;
    this.traffic.leave(previousEdgeId);
    vehicle.currentEdge = edge;
    this.traffic.enter(edge.id);
    this.registry.moveInEdgeIndex(vehicle.id, previousEdgeId, edge.id);
    vehicle.progress = 0;
  }

  /**
   * Routes from the end of `arrival`, the edge a moving vehicle is on, with it
   * as the search's arrival edge so the turn made there obeys the same bans,
   * U-turn rule and turn cost as every later turn. If that constraint leaves no
   * route (e.g. every exit is banned), retries unconstrained rather than
   * stranding the vehicle.
   */
  private async routeFromEdge(
    arrival: Edge,
    destination: Node,
    restrictedHighways: string[],
    request: RouteRequestOptions
  ): Promise<Route | null> {
    const route = await this.network.findRouteAsync(
      arrival.end,
      destination,
      restrictedHighways,
      arrival,
      request
    );
    if (route) return route;
    return this.network.findRouteAsync(
      arrival.end,
      destination,
      restrictedHighways,
      undefined,
      request
    );
  }

  /** The node a dispatch of this vehicle is searched from. */
  private startNode(vehicle: Vehicle): Node {
    return vehicle.progress === 0
      ? this.network.findNearestNode(vehicle.position)
      : vehicle.currentEdge.end;
  }

  // ─── Next edge logic ──────────────────────────────────────────────

  /**
   * Side-effect-free lookahead for speed calculations.
   */
  peekNextEdge(vehicle: Vehicle): Edge {
    const currentEdge = vehicle.currentEdge;

    // If the vehicle is following a route, the turn it will actually make is
    // the next edge on that route — not an arbitrary connected edge. Resolve
    // it without mutating any state (this method must stay side-effect-free).
    const route = this.routes.get(vehicle.id);
    if (route && route.edges.length > 0) {
      const edgeIndex = this.routeEdgeIndex(vehicle);
      if (edgeIndex >= 0 && edgeIndex < route.edges.length - 1) {
        return route.edges[edgeIndex + 1];
      }
      // Route exhausted or vehicle off-route → fall through to connected guess.
    }

    const possibleEdges = this.network.getWanderEdges(currentEdge);
    if (possibleEdges.length === 0) {
      return this.network.getFallbackEdge(currentEdge);
    }
    return possibleEdges[0];
  }

  getNextEdge(vehicle: Vehicle, currentEdge: Edge = vehicle.currentEdge): Edge {
    let possibleEdges = this.network.getWanderEdges(currentEdge);
    if (this.activeIncidents.size > 0) {
      possibleEdges = this.besidesClosures(currentEdge, possibleEdges);
    }
    if (possibleEdges.length === 0) {
      return this.network.getFallbackEdge(currentEdge);
    }
    const vehicleVisitedEdges = this.registry.getVisitedEdges(vehicle.id);
    const unvisitedEdges = possibleEdges.filter((e) => !vehicleVisitedEdges?.has(e.id));
    if (unvisitedEdges.length > 0) {
      const nextEdge = unvisitedEdges[Math.floor(this.random.next() * unvisitedEdges.length)];
      vehicleVisitedEdges?.add(nextEdge.id);
      return nextEdge;
    }
    return possibleEdges[Math.floor(this.random.next() * possibleEdges.length)];
  }

  /**
   * Of the roads at the end of `from`, those to take while others are closed: not
   * one that only leads up to a closure, rather back the way the vehicle came.
   * Where there is no way out any more it is the closed road itself, so that the
   * vehicle waits at the barrier until it opens. On a one-way road it must not
   * turn round.
   */
  private besidesClosures(from: Edge, roads: Edge[]): Edge[] {
    const { network } = this;
    const open = roads.filter((edge) => !network.isClosed(edge.id));
    if (roads.length > 0 && !network.hasNoWayOut(from.end)) {
      const leadingOn = open.filter((edge) => !network.hasNoWayOut(edge.end));
      if (leadingOn.length > 0) return leadingOn;
      const back = network.getOppositeEdge(from);
      if (back && !network.isClosed(back.id)) return [back];
    }
    return open.length > 0 ? open : roads.slice(0, 1);
  }

  /**
   * Get next edge for vehicle, either from route or random selection.
   */
  getNextEdgeForVehicle(
    vehicle: Vehicle,
    route?: Route
  ): { edge: Edge; edgeIndex?: number } | null {
    if (route) {
      const edgeIndex = this.routeEdgeIndex(vehicle);
      vehicle.edgeIndex = edgeIndex;

      if (edgeIndex < route.edges.length - 1) {
        return {
          edge: route.edges[edgeIndex + 1],
          edgeIndex: edgeIndex + 1,
        };
      } else {
        return this.handleRouteCompleted(vehicle);
      }
    } else {
      const nextEdge = this.activeFlow?.nextWanderEdge(vehicle) ?? this.getNextEdge(vehicle);
      return { edge: nextEdge };
    }
  }

  /**
   * Handles when a vehicle completes its current route segment.
   */
  private handleRouteCompleted(vehicle: Vehicle): null {
    this.withdrawReroute(vehicle.id);
    const multiRoute = this.waypointRoutes.get(vehicle.id);

    if (multiRoute && vehicle.waypoints && vehicle.currentWaypointIndex !== undefined) {
      const wpIndex = vehicle.currentWaypointIndex;
      const waypoint = vehicle.waypoints[wpIndex];
      const remaining = vehicle.waypoints.length - wpIndex - 1;

      this.emit("waypoint:reached", {
        vehicleId: vehicle.id,
        waypointIndex: wpIndex,
        waypointLabel: waypoint?.label,
        remaining,
      });

      if (wpIndex < vehicle.waypoints.length - 1) {
        this.dwellAt(vehicle, waypoint);

        const nextLeg = multiRoute.legs[wpIndex + 1];
        if (nextLeg) {
          this.setRouteFor(
            vehicle.id,
            { edges: nextLeg.edges, distance: nextLeg.distance },
            // The leg starts where the previous one ended, so the turn out of
            // the stop is charged like every other turn on the trip.
            vehicle.currentEdge
          );
          vehicle.currentWaypointIndex = wpIndex + 1;
          // Still at the junction it was dispatched from: the first stop was here.
          const atStart =
            vehicle.progress === 0 && nextLeg.edges[0]?.start.id === vehicle.currentEdge.start.id;
          this.takeRoute(vehicle, nextLeg.edges, atStart ? 0 : -1);
          // The leg was planned when the trip was; a road on it may have closed.
          this.avoidNewIncidents(vehicle.id, this.tripPlannedAt.get(vehicle.id) ?? 0);
        }
        return null;
      } else {
        this.emit("route:completed", { vehicleId: vehicle.id });
        this.onTripFinished?.(vehicle.id);
        this.clearWaypointState(vehicle);
        this.dwellAt(vehicle, waypoint);
        this.deleteRoute(vehicle.id);
        return null;
      }
    }

    this.onTripFinished?.(vehicle.id);
    this.dwellAt(vehicle);
    this.deleteRoute(vehicle.id);
    return null;
  }

  /**
   * Keeps the vehicle at a stop until the stop opens and its dwell has passed.
   * Without a dwell of its own the stop takes a random 10 to 60 s.
   */
  private dwellAt(vehicle: Vehicle, waypoint?: Waypoint): void {
    const dwellSeconds = waypoint?.dwellTime ?? 10 + this.random.next() * 50;
    const opens = Math.max(this.now(), waypoint?.notBefore ?? 0);
    vehicle.dwellUntil = opens + dwellSeconds * 1000;
    vehicle.speed = 0; // Will be set by caller via options.minSpeed
  }

  private clearWaypointState(vehicle: Vehicle): void {
    vehicle.waypoints = undefined;
    vehicle.currentWaypointIndex = undefined;
    this.waypointRoutes.delete(vehicle.id);
    this.tripPlannedAt.delete(vehicle.id);
  }

  /** Publishes how many vehicles have at least one unsuccessful attempt at a route. */
  private publishUnroutedCount(): void {
    this.onUnroutedCount(this.unroutedAttempts.size);
  }

  // ─── Position update core ─────────────────────────────────────────

  /**
   * Unified position update logic for both random and route-based movement.
   */
  updatePositionCore(
    vehicle: Vehicle,
    deltaMs: number,
    options: StartOptions,
    route?: Route
  ): void {
    let remainingDistance = (vehicle.speed / 3600) * (deltaMs / 1000);
    // Learned speed profiles: only route-following vehicles are measured (see
    // TraversalRecorder). `msLeft` is the movement time not yet attributed to
    // an edge; speed is constant within a tick, so the time spent reaching an
    // edge's end is its share of the distance.
    let recorder = route ? this.traversals : null;
    if (recorder && this.activeFlow?.isDisturbed(vehicle)) {
      recorder.forget(vehicle);
      recorder = null;
    }
    let msLeft = deltaMs;

    while (remainingDistance > 0) {
      const edgeRemaining = (1 - vehicle.progress) * vehicle.currentEdge.distance;

      if (remainingDistance >= edgeRemaining) {
        vehicle.progress = 1;
        // speed > 0 here (remainingDistance > 0); km/h -> km per ms is / 3.6e6.
        const msToEnd = recorder ? edgeRemaining / (vehicle.speed / 3_600_000) : 0;
        remainingDistance -= edgeRemaining;

        this.updateVehiclePositionAndBearing(vehicle);

        const completedEdge = vehicle.currentEdge;
        const nextEdgeResult = this.getNextEdgeForVehicle(vehicle, route);
        if (nextEdgeResult && this.closesAhead(vehicle, nextEdgeResult.edge)) {
          vehicle.speed = 0;
          break;
        }
        this.onEdgePassed?.(vehicle);
        if (recorder) {
          msLeft -= msToEnd;
          recorder.exit(vehicle, msToEnd, nextEdgeResult?.edge ?? null, options.turnThreshold);
        }
        if (!nextEdgeResult) {
          // Set speed from options after handleRouteCompleted set it to 0. In
          // real traffic a vehicle at its stop stands.
          vehicle.speed = this.activeFlow ? 0 : options.minSpeed;
          return;
        }

        const previousEdgeId = vehicle.currentEdge.id;
        this.traffic.leave(previousEdgeId);
        vehicle.currentEdge = nextEdgeResult.edge;
        this.traffic.enter(nextEdgeResult.edge.id);
        this.registry.moveInEdgeIndex(vehicle.id, previousEdgeId, nextEdgeResult.edge.id);
        vehicle.progress = 0;
        if (nextEdgeResult.edgeIndex !== undefined) {
          vehicle.edgeIndex = nextEdgeResult.edgeIndex;
        }
        recorder?.enter(vehicle, completedEdge, nextEdgeResult.edge, options.turnThreshold);
      } else {
        vehicle.progress += remainingDistance / vehicle.currentEdge.distance;
        remainingDistance = 0;

        this.updateVehiclePositionAndBearing(vehicle);
      }
    }
    // Whatever is left (including a whole tick at speed 0) was spent on the
    // edge the vehicle is on now.
    recorder?.accrue(vehicle, msLeft);
  }

  private updateVehiclePositionAndBearing(vehicle: Vehicle): void {
    vehicle.position = utils.interpolatePosition(
      vehicle.currentEdge.start.coordinates,
      vehicle.currentEdge.end.coordinates,
      vehicle.progress
    );
    vehicle.bearing = vehicle.currentEdge.bearing;
  }

  // ─── Vehicle update logic ─────────────────────────────────────────

  /**
   * Updates a single vehicle's state for one tick.
   */
  updateVehicle(vehicle: Vehicle, deltaMs: number, options: StartOptions): void {
    if (this.waiting.size > 0 && this.waiting.has(vehicle.id)) return;
    if (vehicle.dwellUntil) {
      if (this.now() < vehicle.dwellUntil) return;
      vehicle.dwellUntil = undefined;
      // A dwell at an INTERMEDIATE stop already has the next leg loaded (see
      // handleRouteCompleted), so the vehicle resumes its trip. Only a dwell
      // with nothing left to drive — the end of a route, where the route was
      // deleted — means the vehicle needs somewhere new to go. Wandering off
      // here regardless is what used to strand a job's dropoff leg.
      if (!this.routes.has(vehicle.id)) this.setRandomDestination(vehicle.id);
      return;
    }

    const route = this.routes.get(vehicle.id);
    if (route?.edges.length === 0 && vehicle.waypoints) {
      // The next stop is where the vehicle already stands.
      this.handleRouteCompleted(vehicle);
      return;
    }
    if (!route && this.holdIdle) {
      vehicle.speed = 0;
      return;
    }
    const flow = this.activeFlow;
    if (flow) this.driveInTraffic(flow, vehicle, deltaMs, options, route);
    else this.updateSpeed(vehicle, deltaMs, options);

    if (!route || route.edges.length === 0) {
      this.updatePositionCore(vehicle, deltaMs, options);
      // Same clock as dwell. A vehicle whose search is still queued or running
      // is not asked for again: that would only make the queue longer.
      const now = this.now();
      const lastAttempt = this.lastPathfindAttempt.get(vehicle.id) ?? 0;
      if (now - lastAttempt > this.retryDelayMs(vehicle) && !this.tickets.has(vehicle.id)) {
        this.lastPathfindAttempt.set(vehicle.id, now);

        const attempts = (this.unroutedAttempts.get(vehicle.id) ?? 0) + 1;
        this.unroutedAttempts.set(vehicle.id, attempts);
        if (attempts === 1 || attempts % UNROUTED_LOG_SAMPLE_RATE === 0) {
          const unroutedForMs = attempts * this.pathfindCooldownMs;
          logger.warn(
            `Vehicle ${vehicle.id} still unrouted after ${attempts} pathfind attempt(s) ` +
              (this.network.isInMainPart(vehicle.currentEdge.end)
                ? `(~${unroutedForMs}ms)`
                : "on a road cut off from the main part of the map")
          );
        }
        this.publishUnroutedCount();

        this.setRandomDestination(vehicle.id);
      }
    } else {
      this.updatePositionCore(vehicle, deltaMs, options, route);
      if (vehicle.speed === 0) this.lookForWayRound(vehicle);
    }
    flow?.moved(vehicle);
  }

  /** Whether a road closure begins at the end of the vehicle's edge; one inside may drive out. */
  private closesAhead(vehicle: Vehicle, next: Edge): boolean {
    return this.network.isClosed(next.id) && !this.network.isClosed(vehicle.currentEdge.id);
  }

  /**
   * Asks again, now and then, for a way round the closure a vehicle stands at.
   * The search made when the road closed can have come too late or found none.
   */
  private lookForWayRound(vehicle: Vehicle): void {
    if (this.activeIncidents.size === 0 || this.tickets.has(vehicle.id)) return;
    const next = this.peekNextEdge(vehicle);
    if (!this.closesAhead(vehicle, next)) return;
    const now = this.now();
    if (now - (this.lastPathfindAttempt.get(vehicle.id) ?? 0) < WAY_ROUND_RETRY_MS) return;
    this.lastPathfindAttempt.set(vehicle.id, now);
    for (const [incidentId, { edgeIds }] of this.activeIncidents) {
      if (!edgeIds.has(next.id)) continue;
      this.reroute(vehicle.id, incidentId);
      return;
    }
  }

  /** {@link updateSpeed} for the realistic traffic model. */
  private driveInTraffic(
    flow: TrafficFlow,
    vehicle: Vehicle,
    deltaMs: number,
    options: StartOptions,
    route: Route | undefined
  ): void {
    const cap = this.speedCap(
      vehicle,
      options,
      this.traffic.getBackgroundFactor(vehicle.currentEdge.highway)
    );
    let temper = this.tempers.get(vehicle);
    if (temper === undefined || this.random.next() < deltaMs / 5000) {
      temper = 1 + (this.random.next() * 2 - 1) * options.speedVariation;
      this.tempers.set(vehicle, temper);
    }
    const desired = Math.min(getProfile(vehicle.type).maxSpeed, cap * temper);
    const driven = route?.edges.length ? route : undefined;
    flow.drive(vehicle, deltaMs, desired, driven, this.routeEdgeIndex(vehicle));
  }

  /**
   * How long an unrouted vehicle waits before asking again. Outside the main
   * part of the map there may be no route to find, ever, so the wait doubles
   * with each attempt, up to a limit: a road it takes may still lead back.
   */
  private retryDelayMs(vehicle: Vehicle): number {
    if (this.network.isInMainPart(vehicle.currentEdge.end)) return this.pathfindCooldownMs;
    const attempts = this.unroutedAttempts.get(vehicle.id) ?? 0;
    return this.pathfindCooldownMs * 2 ** Math.min(attempts, MAX_RETRY_DOUBLINGS);
  }

  // ─── Heat-zone intensity ──────────────────────────────────────────

  /**
   * Intensity of the heat zone covering `position`, or null when no zone with a
   * usable intensity covers it. Overlapping zones resolve to the hottest one —
   * a vehicle inside two zones experiences the worse of them, not their sum.
   *
   * Delegates to `HeatZoneManager`, which already owns the spatial grid and the
   * point-in-polygon test. A second implementation here would eventually
   * disagree with the one deciding `isPositionInHeatZone`, and the speed model
   * would then penalise a vehicle the zone index says is outside every zone.
   *
   * A network that cannot answer (test doubles, future transports) yields null,
   * which is the legacy flat-penalty path.
   *
   * @param position - `[latitude, longitude]`.
   */
  private getHeatZoneIntensity(position: [number, number]): number | null {
    if (typeof this.network.getHeatZoneIntensityAt !== "function") return null;
    return this.network.getHeatZoneIntensityAt(position);
  }

  // ─── Speed update ─────────────────────────────────────────────────

  /**
   * The speed (km/h) the road, the time of day, heat zones, weather and incidents
   * leave a vehicle on its current edge. `congestion` is the traffic model's own
   * factor for the vehicles around it.
   */
  private speedCap(vehicle: Vehicle, options: StartOptions, congestion: number): number {
    const profile = getProfile(vehicle.type);
    // Free-flow speed, not the posted limit: it is what the routing cost is
    // priced at, so simulated driving matches the ETA the route was chosen on.
    const edgeMaxSpeed = vehicle.currentEdge.freeFlowSpeed ?? vehicle.currentEdge.maxSpeed;

    const adjustedEdgeMaxSpeed = edgeMaxSpeed * this.nightFactor(vehicle.currentEdge);

    // Ambulances short-circuit before any intensity lookup: `ignoreHeatZones`
    // means heat zones do not exist for them, at ANY intensity.
    const inHeatZone =
      !profile.ignoreHeatZones && this.network.isPositionInHeatZone(vehicle.position);
    const speedFactor = inHeatZone
      ? heatZoneSpeedFactorFor(
          options.heatZoneSpeedFactor,
          this.getHeatZoneIntensity(vehicle.position)
        )
      : 1;

    // ─── Heat zone vs BPR composition: MIN, not product ───────────────
    // These two terms are not independent. `TrafficManager.getCongestionFactor`
    // scales edge occupancy by `getDemandMultiplier(profile, hour, highway)`,
    // and heat-zone intensity is now `baseIntensity * getDemandMultiplier(...)`
    // from that SAME curve (see HeatZoneManager.applyTimeOfDay). Multiplying
    // them would apply the identical rush-hour demand signal twice — at 17:00
    // (demand 2.5 on arterials) a vehicle on a busy arterial inside a blooming
    // zone would eat a squared demand penalty that neither model claims.
    //
    // So they compose as the strongest binding constraint rather than a
    // product: whichever mechanism says "slower" governs. Each model keeps its
    // full individual range (heat zones alone still slow to their factor;
    // congestion alone still slows to its factor), the shared demand term is
    // counted exactly once, and — because both are <= 1 — the composed factor
    // is never weaker than either term alone.
    //
    // The rejected alternative was de-trending: dividing the demand multiplier
    // back out of the intensity before applying it. That leaves the product
    // intact but requires RouteManager to know the traffic profile, the zone's
    // baseIntensity (which the wire format does not carry) and the exact
    // clamping applyTimeOfDay used — three couplings that silently produce
    // wrong numbers the moment any of them drifts.
    const environmentFactor = Math.min(speedFactor, congestion);

    // Weather (fleetsim-all-1ajn.5) is a genuinely independent physical effect
    // — unlike heat zones and congestion it shares no demand curve with
    // anything else in this method — so it composes by MULTIPLYING rather than
    // MIN-ing with `environmentFactor`. That's the same composition
    // `applyDynamicCost` uses for weather x incidents in the routing cost, so a
    // route's ETA and how fast the vehicle actually drives it agree.
    const weatherFactor = this.network.getWeatherFactor();
    // An incident on this very edge slows whoever is still on it, by the factor
    // routing priced the edge at (a closure leaves a crawl to get out).
    const incidentFactor = this.network.incidentSpeedFactor(vehicle.currentEdge.id);
    return (
      Math.min(profile.maxSpeed, adjustedEdgeMaxSpeed) *
      environmentFactor *
      weatherFactor *
      incidentFactor
    );
  }

  /** Main roads are driven a little faster than usual at night. */
  private nightFactor(edge: Edge): number {
    const hour = this.getClockHour?.() ?? new Date().getHours();
    const isHighway = edge.highway === "trunk" || edge.highway === "primary";
    return (hour >= 22 || hour < 5) && isHighway ? 1.1 : 1.0;
  }

  updateSpeed(vehicle: Vehicle, deltaMs: number, options: StartOptions): void {
    const profile = getProfile(vehicle.type);
    const congestion = this.traffic.getCongestionFactor(
      vehicle.currentEdge.id,
      vehicle.currentEdge.distance,
      vehicle.currentEdge.highway
    );
    const effectiveMax = this.speedCap(vehicle, options, congestion);

    if (!vehicle.targetSpeed || this.random.next() < deltaMs / 5000) {
      const variation = 1 + (this.random.next() * 2 - 1) * options.speedVariation;
      vehicle.targetSpeed = Math.min(
        effectiveMax,
        Math.max(profile.minSpeed, effectiveMax * variation)
      );
    }

    const nextEdge = this.peekNextEdge(vehicle);
    if (nextEdge) {
      const rawDiff = Math.abs(nextEdge.bearing - vehicle.bearing);
      const bearingDiff = rawDiff > 180 ? 360 - rawDiff : rawDiff;
      if (bearingDiff > options.turnThreshold) {
        const sharpness = Math.min(bearingDiff / 180, 1);
        vehicle.targetSpeed = Math.max(profile.minSpeed, effectiveMax * (1 - sharpness * 0.6));
      }
    }

    const ahead = this.registry.findVehicleAhead(vehicle);

    if (ahead) {
      const gap = (ahead.progress - vehicle.progress) * vehicle.currentEdge.distance;
      const minGap = FOLLOWING_DISTANCE_BY_SIZE[profile.size];
      if (gap < minGap) {
        vehicle.targetSpeed = Math.min(vehicle.targetSpeed, ahead.speed * 0.9);
      }
    }

    const deltaSec = deltaMs / 1000;
    const accelRate =
      vehicle.speed < vehicle.targetSpeed ? profile.acceleration : profile.deceleration;
    const diff = vehicle.targetSpeed - vehicle.speed;
    const maxChange = accelRate * deltaSec;
    vehicle.speed = vehicle.speed + Math.sign(diff) * Math.min(Math.abs(diff), maxChange);
    vehicle.speed = Math.min(effectiveMax, Math.max(profile.minSpeed, vehicle.speed));
  }

  // ─── Clock integration ────────────────────────────────────────────

  /** Told of every edge a vehicle completes, for whoever draws its path. */
  onEdgePassed?: (vehicle: Vehicle) => void;

  /** Told when a vehicle reaches the end of its trip, in the middle of a step. */
  onTripFinished?: (vehicleId: string) => void;

  /**
   * Set by the coordinator to provide clock hour for speed calculations.
   */
  getClockHour?: () => number;

  // ─── Pathfinding API ──────────────────────────────────────────────

  /**
   * Driving cost from a vehicle's current position to `destination`, WITHOUT
   * touching its route, edge or progress. Returns `null` when no route exists.
   *
   * This is the probe `JobManager`'s `best_eta` strategy runs against a handful
   * of candidate vehicles before committing one: assignment needs to compare
   * candidates, and `findAndSetRoutes` can't be used for that because it
   * teleports the vehicle onto the first edge of the route it finds.
   *
   * The ETA prices each edge at its free-flow speed capped by the profile's top
   * speed (the movement model's cap) rather than the vehicle's instantaneous
   * `speed`, because an idle candidate has `speed === 0` and
   * would otherwise price out at infinity — exactly backwards, since idle
   * vehicles are the ones worth dispatching.
   *
   * NOT identical to the route search's cost: the ETA models how the simulated
   * vehicle will actually drive the route, so it leaves out the terms the
   * search uses only to CHOOSE a route and that `updateSpeed` never applies to
   * movement — the static surface / smoothness / BPR penalties baked into the
   * base cost. Adding them here would make ETAs disagree with simulated arrival
   * times. Terms both sides share (free-flow or learned speed, node delay, turn
   * cost, weather, incidents) are priced identically.
   */
  async estimateTo(
    vehicleId: string,
    destination: [number, number]
  ): Promise<{ etaSeconds: number; distanceKm: number } | null> {
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) return null;

    const startNode = this.network.findNearestNode(vehicle.position);
    const endNode = this.network.findStopNode(destination);
    if (!endNode) return null;
    if (startNode.connections.length === 0 || endNode.connections.length === 0) return null;

    const profile = getProfile(vehicle.type);
    // Starting at the end of the vehicle's current edge: search with it as the
    // arrival edge (same first-turn rules as a reroute) and charge that turn.
    let arrival: Edge | undefined =
      startNode.id === vehicle.currentEdge.end.id ? vehicle.currentEdge : undefined;
    const route = await this.counted(async () => {
      const constrained = await this.network.findRouteAsync(
        startNode,
        endNode,
        profile.restrictedHighways,
        arrival
      );
      if (constrained || !arrival) return constrained;
      arrival = undefined;
      return this.network.findRouteAsync(startNode, endNode, profile.restrictedHighways);
    });
    if (!route || route.edges.length === 0) return null;

    // Each edge at the speed the movement model caps it at: the edge's free-flow
    // speed, limited by the profile's top speed. Independent of `vehicle.speed`,
    // so an idle candidate still gets a finite ETA. Plus each edge's precomputed
    // node-control delay (signal/stop/give-way/crossing/level-crossing/traffic-
    // calming at the edge's end) — the same term `applyDynamicCost` adds during
    // pathfinding, so `best_eta` candidate comparisons and the route search
    // price a stop/signal the same way. In the simple traffic model
    // `updateSpeed` has no stopping logic of its own (it only slows for turns/
    // following distance/heat zones/congestion), so there is nothing to
    // double-count against. In the realistic model `pricingInputs` replaces the
    // node and turn terms with what that model costs on average.
    //
    // Plus the turn cost between consecutive edges, again exactly as the search
    // charges it (pathfinding/turns.ts) — including the first turn off the
    // vehicle's current edge when the route starts at its end node. This deliberately does NOT mirror
    // `updateSpeed`'s turn slowdown: that one is a pure-geometry speed dip
    // (any bearing change over TURN_THRESHOLD, drive-side agnostic) whose time
    // loss depends on the vehicle's acceleration profile, while the turn
    // penalty prices the manoeuvre (yielding, crossing oncoming traffic,
    // U-turns) that the movement model does not simulate. Both share the 30°
    // "straight on" threshold by default.
    //
    // An edge with a learned speed in the active profile (speedprofiles/) is
    // priced at that speed instead of free-flow — the (clamped) value the route
    // search itself charged — still capped by the vehicle profile.
    //
    // The global weather factor (fleetsim-all-1ajn.5) scales the resulting
    // speed down, exactly like `applyDynamicCost` scales travel TIME down by
    // the same factor for routing cost (dividing time by a factor < 1 is
    // equivalent to multiplying speed by it), and like `updateSpeed` scales
    // movement. Node delay is NOT scaled by weather (a red
    // light's expected wait doesn't get longer in the rain the way a moving
    // edge's travel time does), matching the routing cost side.
    const pricing = priceRoute(
      route.edges,
      this.pricingInputs(profile.maxSpeed, vehicle.type),
      arrival
    );
    return {
      etaSeconds: pricing.totalSeconds,
      distanceKm: route.distance,
    };
  }

  async findAndSetRoutes(
    vehicleId: string,
    destination: [number, number]
  ): Promise<DirectionResult> {
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) {
      return {
        vehicleId,
        status: "error",
        error: `Vehicle ${vehicleId} not found`,
      };
    }

    const endNode = this.network.findStopNode(destination);
    if (!endNode) return { vehicleId, status: "error", error: `Destination ${CUT_OFF_STOP}` };
    const startNode = this.startNode(vehicle);

    if (startNode.connections.length === 0 || endNode.connections.length === 0) {
      return {
        vehicleId,
        status: "error",
        error: "Start or end node has no connections",
        snappedTo: endNode.coordinates,
      };
    }

    // Never null: a dispatch replaces whatever search the vehicle has.
    const ticket = this.claim(vehicle, "dispatch") as RouteTicket;
    let found: FoundRoute | null;
    try {
      found = await this.searchDispatch(ticket, startNode, endNode);
    } catch (error) {
      const failure = this.failedSearch(ticket, error);
      if (this.holds(ticket)) this.abandonDispatch(ticket);
      return failure;
    }
    if (!this.holds(ticket)) return this.failedSearch(ticket);
    this.release(ticket);
    if (!found || found.route.edges.length === 0) {
      this.abandonDispatch(ticket);
      return {
        vehicleId,
        status: "error",
        error: "No route found to destination",
        snappedTo: endNode.coordinates,
      };
    }

    // A single-destination route replaces any multi-stop one outright. Without
    // this the stale legs survive: `handleRouteCompleted` would take the
    // multi-stop branch when THIS route finishes, emit a `waypoint:reached` for
    // the abandoned trip, and put the vehicle back onto its next leg.
    this.clearWaypointState(vehicle);
    const { route } = found;
    this.setRouteFor(vehicleId, route, found.arrival);
    const eta = this.pricingFor(vehicleId)?.totalSeconds;
    this.emit("direction", {
      vehicleId,
      route: serializeRoute(route),
      eta,
      etaBreakdown: this.etaBreakdownFor(vehicleId),
      reason: "dispatch",
    });
    this.takeRoute(vehicle, route.edges, found.edgeIndex);
    this.avoidNewIncidents(vehicleId, ticket.incidentSeq);

    return {
      vehicleId,
      status: "ok",
      route: {
        start: found.from.coordinates,
        end: endNode.coordinates,
        distance: route.distance,
      },
      eta,
      snappedTo: endNode.coordinates,
    };
  }

  async findAndSetWaypointRoutes(
    vehicleId: string,
    waypoints: Waypoint[]
  ): Promise<DirectionResult> {
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) {
      return {
        vehicleId,
        status: "error",
        error: `Vehicle ${vehicleId} not found`,
      };
    }

    if (waypoints.length === 0) {
      return { vehicleId, status: "error", error: "No waypoints provided" };
    }

    const nodes: Node[] = [];
    for (const [failedWaypoint, { position }] of waypoints.entries()) {
      const node = this.network.findStopNode(position);
      if (!node) {
        const error = `Waypoint ${failedWaypoint} ${CUT_OFF_STOP}`;
        return { vehicleId, status: "error", error, failedWaypoint };
      }
      nodes.push(node);
    }
    const startNode = this.startNode(vehicle);
    const unreachable = [startNode, ...nodes].findIndex((node) => node.connections.length === 0);
    if (unreachable !== -1) {
      const failedWaypoint = Math.max(0, unreachable - 1);
      return {
        vehicleId,
        status: "error",
        error: `Waypoint ${failedWaypoint} has no connected road nearby`,
        failedWaypoint,
        snappedTo: nodes[failedWaypoint].coordinates,
      };
    }

    const { restrictedHighways } = getProfile(vehicle.type);
    const ticket = this.claim(vehicle, "dispatch") as RouteTicket;
    const plannedAt = ticket.incidentSeq;
    // Only the first leg depends on where the vehicle is, so all of them are
    // searched at once. It goes first: the others are worth nothing without it.
    let rest: Promise<PromiseSettledResult<Route | null>[]>;
    const first = this.searchDispatch(ticket, startNode, nodes[0], () => rest);
    rest = Promise.allSettled(
      nodes.slice(1).map((node, i) =>
        this.counted(() =>
          this.network.findRouteAsync(nodes[i], node, restrictedHighways, undefined, {
            priority: "dispatch",
            signal: ticket.abort.signal,
          })
        )
      )
    );

    const [[approach], onward] = await Promise.all([Promise.allSettled([first]), rest]);
    if (!this.holds(ticket)) return this.failedSearch(ticket);
    const legRoutes: Route[] = [];
    for (const [i, search] of [approach, ...onward].entries()) {
      if (search.status === "rejected") {
        const failure = this.failedSearch(ticket, search.reason);
        this.abandonDispatch(ticket);
        return failure;
      }
      if (!search.value) {
        this.abandonDispatch(ticket);
        return {
          vehicleId,
          status: "error",
          error: `No route found for leg ${i} (waypoint ${i} → ${i + 1})`,
          failedWaypoint: i,
          snappedTo: nodes[i].coordinates,
        };
      }
      legRoutes.push("route" in search.value ? search.value.route : search.value);
    }
    const found = (approach as PromiseFulfilledResult<FoundRoute>).value;
    this.release(ticket);

    const starts = [found.from, ...nodes];
    const legs = legRoutes.map(({ edges, distance }, waypointIndex) => ({
      edges,
      distance,
      waypointIndex,
    }));
    const legResults = legs.map(({ edges, distance }, i) => ({
      start: starts[i].coordinates,
      end: nodes[i].coordinates,
      distance,
      seconds: this.price(
        vehicleId,
        { edges, distance },
        i === 0 ? found.arrival : legs[i - 1].edges.at(-1)
      ).totalSeconds,
    }));
    const totalDistance = legs.reduce((sum, leg) => sum + leg.distance, 0);
    const allEdges = legs.flatMap((leg) => leg.edges);

    const multiRoute: MultiStopRoute = { legs, totalDistance };
    this.waypointRoutes.set(vehicleId, multiRoute);
    this.tripPlannedAt.set(vehicleId, plannedAt);

    vehicle.waypoints = waypoints;
    vehicle.currentWaypointIndex = 0;

    const stitchedRoute: Route = { edges: allEdges, distance: totalDistance };
    this.setRouteFor(vehicleId, found.route, found.arrival);
    this.takeRoute(vehicle, found.route.edges, found.edgeIndex);

    // The whole trip, not the active first leg: a multi-stop direction is the
    // client's view of the entire run, so it is priced (and serialized) on the
    // stitched route rather than through the per-vehicle active-route caches.
    const stitchedPricing = this.price(vehicleId, stitchedRoute, found.arrival);

    // The emitted direction shows the full stitched multi-leg route, which is
    // distinct from the active (first-leg) route stored above.
    this.emit("direction", {
      vehicleId,
      route: serializeRoute(stitchedRoute),
      eta: stitchedPricing.totalSeconds,
      etaBreakdown: stitchedPricing.breakdown,
      waypoints,
      currentWaypointIndex: 0,
      reason: "waypoints",
    });
    this.avoidNewIncidents(vehicleId, ticket.incidentSeq);

    return {
      vehicleId,
      status: "ok",
      route: {
        start: legResults[0].start,
        end: legResults[legResults.length - 1].end,
        distance: totalDistance,
      },
      eta: stitchedPricing.totalSeconds,
      snappedTo: legResults[legResults.length - 1].end,
      waypointCount: waypoints.length,
      legs: legResults,
    };
  }

  // ─── Incident rerouting ───────────────────────────────────────────

  /**
   * Reroutes every vehicle with the incident ahead of it. They all queue at
   * once: the worker pool hands out searches as it has room, dispatches first.
   */
  handleIncidentCreated(incident: Incident): void {
    const edgeIds = new Set(incident.edgeIds);
    this.activeIncidents.set(incident.id, { seq: ++this.incidentSeq, edgeIds });
    for (const vehicleId of [...this.routes.keys()]) {
      this.avoid(vehicleId, incident.id, edgeIds);
    }
  }

  /**
   * Has the vehicle change its route if the incident affects it. One that nobody
   * sent anywhere gives up a destination that a closure cut off.
   *
   * @returns Whether it does.
   */
  private avoid(vehicleId: string, incidentId: string, edgeIds: Set<string>): boolean {
    if (this.isHeadingForPocket(vehicleId)) this.setRandomDestination(vehicleId);
    else if (this.liesAhead(vehicleId, edgeIds)) this.reroute(vehicleId, incidentId);
    else return false;
    return true;
  }

  private isHeadingForPocket(vehicleId: string): boolean {
    const vehicle = this.registry.get(vehicleId);
    const route = this.routes.get(vehicleId);
    if (!vehicle || !route || !this.wanderRoutes.has(route)) return false;
    const destination = route.edges.at(-1)?.end;
    return (
      destination !== undefined &&
      this.network.isCutOffByClosure(destination) &&
      !this.network.hasNoWayOut(vehicle.currentEdge.end)
    );
  }

  handleIncidentCleared(incidentId: string): void {
    this.activeIncidents.delete(incidentId);
  }

  /** Drops every known incident, e.g. before the active ones are announced again. */
  forgetIncidents(): void {
    this.activeIncidents.clear();
  }

  /** Whether the vehicle's active route still has to cross one of these edges. */
  private liesAhead(vehicleId: string, edgeIds: Set<string>): boolean {
    const vehicle = this.registry.get(vehicleId);
    const route = this.routes.get(vehicleId);
    if (!vehicle || !route) return false;
    const currentIdx = vehicle.edgeIndex ?? 0;
    return route.edges.some((edge, idx) => idx > currentIdx && edgeIds.has(edge.id));
  }

  /**
   * Reroutes a vehicle whose route was searched before an incident that lies on
   * it was announced: it had no route to check at the time.
   */
  private avoidNewIncidents(vehicleId: string, searchedAt: number): void {
    if (searchedAt === this.incidentSeq) return;
    for (const [incidentId, { seq, edgeIds }] of this.activeIncidents) {
      if (seq > searchedAt && this.avoid(vehicleId, incidentId, edgeIds)) return;
    }
  }

  /** Searches a fresh route to the vehicle's destination and applies it if still valid. */
  private reroute(vehicleId: string, incidentId: string): void {
    const vehicle = this.registry.get(vehicleId);
    const route = this.routes.get(vehicleId);
    if (!vehicle || !route) return;
    const ticket = this.claim(vehicle, "reroute");
    if (!ticket) return;
    const wandering = this.wanderRoutes.has(route);

    this.searchOnward(ticket, route.edges[route.edges.length - 1].end)
      .then((found) => {
        if (!found && wandering && this.holds(ticket) && this.routes.get(vehicleId) === route) {
          // Nobody sent it there, so it goes somewhere else.
          this.deleteRoute(vehicleId);
          this.setRandomDestination(vehicleId);
          return;
        }
        // The trip may have ended while the search ran.
        if (!found || found.route.edges.length === 0 || !this.routes.has(vehicleId)) return;

        this.setRouteFor(vehicleId, found.route, found.arrival);
        if (wandering) this.wanderRoutes.add(found.route);
        vehicle.edgeIndex = found.edgeIndex;

        const serialized = serializeRoute(found.route);
        this.emit("vehicle:rerouted", { vehicleId, incidentId, newRoute: serialized });
        this.emit("direction", {
          vehicleId,
          route: serialized,
          eta: this.pricingFor(vehicleId)?.totalSeconds,
          etaBreakdown: this.etaBreakdownFor(vehicleId),
          reason: "reroute",
        });
        this.avoidNewIncidents(vehicleId, ticket.incidentSeq);
      })
      .catch((error) => this.reportSearchFailure(vehicleId, error))
      .finally(() => this.release(ticket));
  }

  // ─── Reset ────────────────────────────────────────────────────────

  reset(): void {
    this.routes = new Map();
    this.waypointRoutes = new Map();
    this.lastPathfindAttempt = new Map();
    this.routePricing = new Map();
    this.tripPlannedAt.clear();
    this.unroutedAttempts.clear();
    this.routeGenerations.clear();
    const { tickets } = this;
    this.tickets = new Map();
    for (const ticket of tickets.values()) ticket.abort.abort();
    this.waiting.clear();
    this.stats = noRouting();
    this.publishUnroutedCount();
  }
}
