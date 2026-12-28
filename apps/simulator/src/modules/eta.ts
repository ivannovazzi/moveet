import type { Edge, EtaBreakdown } from "../types";

/**
 * Route ETA pricing — the one place a route is turned into seconds.
 *
 * **Why this is not `distance / vehicle.speed`.** That was the old
 * `estimateRouteDuration`, and it priced the WHOLE remaining route at the
 * vehicle's *instantaneous* speed. A vehicle easing through a turn at 8 km/h
 * on one 40-metre edge had every kilometre still ahead of it priced at 8 km/h,
 * so the broadcast ETA moved by the same ratio as the speedometer. The ETA was
 * a reciprocal of current speed with extra steps, and none of the inputs this
 * epic added (learned speeds, typed node delays, turn penalties, weather)
 * reached it.
 *
 * Pricing here is a property of the ROUTE and the network's current state, not
 * of how fast the vehicle happens to be going this tick. Each edge is priced at
 * the speed the movement model will cap it at, so small speed excursions move
 * the ETA only by the time they actually cost on the edge they happen on.
 *
 * The terms match `RouteManager.estimateTo`'s contract exactly, because that
 * function now calls this one:
 *
 *  - **Edge speed** — the learned profile speed if the edge has one, else its
 *    free-flow speed, else the posted limit; capped by the vehicle profile's
 *    top speed, then scaled by the global weather factor and by any incident on
 *    the edge. Scaling speed by a factor is equivalent to the routing cost's
 *    dividing travel time by it.
 *  - **Node delay** — the edge's precomputed `nodeDelayH` (signal / stop /
 *    give-way / crossing / level crossing / traffic calming at its end node),
 *    additive and deliberately NOT weather-scaled: a red light's expected wait
 *    doesn't grow in the rain the way a moving edge's travel time does.
 *  - **Turn cost** — the manoeuvre cost of turning ONTO this edge from the
 *    previous one, priced by the same `pathfinding/turns.ts` model the search
 *    charges, including the first turn off the vehicle's current edge.
 *
 * It deliberately leaves out the terms the route SEARCH uses only to choose
 * between routes and that `updateSpeed` never applies to movement — the static
 * surface/smoothness/BPR penalties in the base cost. Including them would make
 * ETAs disagree with simulated arrival.
 */

/** Minimum speed (km/h) an edge may be priced at, so a pathological input can't divide by ~0. */
const MIN_PRICED_SPEED_KMH = 1;

/**
 * The network- and vehicle-side inputs pricing needs. An interface rather than
 * a `RoadNetwork` so the pricing is testable without a graph, and so the worker
 * side could reuse it without importing the whole network module.
 */
export interface EtaPricingInputs {
  /** Learned per-edge speed (km/h) from the active speed profile, if any. */
  learnedSpeedKmh(edge: Edge): number | undefined;
  /** Manoeuvre cost in hours for turning from `from` onto `to`. */
  turnCostHours(from: Edge, to: Edge): number;
  /** Global weather speed multiplier in (0, 1]. */
  weatherFactor: number;
  /** The vehicle profile's top speed (km/h) — the movement model's cap. */
  profileMaxSpeed: number;
  /** Speed multiplier in (0, 1] of the incidents on an edge; absent = none anywhere. */
  incidentFactor?(edge: Edge): number;
  /** Version of the incident set behind {@link incidentFactor}. */
  incidentVersion?: number;
  /**
   * What the realistic traffic model really costs, in place of the averages the
   * route search uses: seconds lost at the end of an edge and turning onto the
   * next one at a given speed, and the slowdown by unsimulated traffic (not
   * applied to a learned speed, which has it built in).
   */
  traffic?: {
    nodeDelaySeconds(edge: Edge, speedKmh: number): number;
    turnDelaySeconds(from: Edge, to: Edge, speedKmh: number): number;
    backgroundFactor(edge: Edge): number;
  };
  /** Version of the traffic model behind {@link traffic}. */
  trafficVersion?: number;
  /** Version of the learned speeds behind {@link learnedSpeedKmh}. */
  speedProfileVersion?: number;
}

/**
 * Edges in one stretch of a priced route. The time left is kept for the start of
 * every stretch, and edge by edge only for the one the vehicle is on.
 */
const STRETCH = 32;

/** The edges of one stretch, priced one by one. */
interface PricedStretch {
  index: number;
  /**
   * Seconds of driving along each edge: the part of its cost that accrues
   * linearly, without the node delay and the turn onto it. Kept so a part-driven
   * edge can be discounted correctly; see {@link remainingEtaSeconds}.
   */
  drivingSeconds: Float64Array;
  /** Seconds from the start of each edge to the end of the route. */
  secondsLeft: Float64Array;
}

/**
 * A priced route, with the sums that make a live ETA O(1). Every routed vehicle
 * has one, and routes have hundreds of edges, so it does not keep a price per
 * edge. It keeps what they were worked out from and prices a stretch again when
 * the vehicle gets there, which comes to the same numbers.
 */
export interface RoutePricing {
  edges: readonly Edge[];
  arrivalEdge: Edge | undefined;
  inputs: EtaPricingInputs;
  /**
   * The learned speed (km/h) each edge was priced at, 0 for none; null when no edge
   * has one. They change while a route is under way, and it stays priced at these.
   */
  learnedSpeeds: Float32Array | null;
  /** Seconds from the start of each stretch to the end of the route, and 0 for the end. */
  marks: Float64Array;
  /** The stretch asked for last. */
  stretch: PricedStretch | null;
  /** Total route time in seconds. */
  totalSeconds: number;
  breakdown: EtaBreakdown;
  /**
   * The weather factor pricing was computed at. Callers cache a `RoutePricing`
   * per vehicle and reprice when the live factor no longer matches this.
   */
  pricedAtWeatherFactor: number;
  /** Like {@link pricedAtWeatherFactor}, for the incident set. */
  pricedAtIncidentVersion: number;
  /** Like {@link pricedAtWeatherFactor}, for the traffic model. */
  pricedAtTrafficVersion: number;
  /** The learned speeds it was priced with. */
  pricedAtSpeedProfileVersion: number;
}

/** An empty pricing, for a vehicle with no route. Shared, so it allocates nothing. */
const EMPTY_PRICING: RoutePricing = Object.freeze({
  edges: [],
  arrivalEdge: undefined,
  inputs: {
    learnedSpeedKmh: () => undefined,
    turnCostHours: () => 0,
    weatherFactor: 1,
    profileMaxSpeed: 0,
  },
  learnedSpeeds: null,
  marks: new Float64Array(1),
  stretch: null,
  totalSeconds: 0,
  breakdown: Object.freeze({
    drivingSeconds: 0,
    nodeDelaySeconds: 0,
    turnSeconds: 0,
    weatherFactor: 1,
    learnedDistanceShare: 0,
  }),
  pricedAtWeatherFactor: 1,
  pricedAtIncidentVersion: 0,
  pricedAtTrafficVersion: 0,
  pricedAtSpeedProfileVersion: 0,
}) as RoutePricing;

/** What {@link priceEdge} found: one object for all calls, as there are millions of them. */
const cost = { driving: 0, nodeDelay: 0, turn: 0 };

/** Prices edge `i` of a route into {@link cost}, and returns the seconds it takes in all. */
function priceEdge(
  edges: readonly Edge[],
  i: number,
  inputs: EtaPricingInputs,
  arrivalEdge: Edge | undefined,
  learned: number | undefined
): number {
  const { weatherFactor, traffic } = inputs;
  const edge = edges[i];
  const previous = i > 0 ? edges[i - 1] : arrivalEdge;
  const baseSpeed = learned ?? edge.freeFlowSpeed ?? edge.maxSpeed;
  const speed = Math.max(
    Math.min(inputs.profileMaxSpeed, baseSpeed) *
      (traffic && learned === undefined ? traffic.backgroundFactor(edge) : 1) *
      weatherFactor *
      (inputs.incidentFactor?.(edge) ?? 1),
    MIN_PRICED_SPEED_KMH
  );

  cost.driving = (edge.distance / speed) * 3600;
  cost.turn = 0;
  if (traffic) {
    // The last edge ends at the destination, where nobody waits for a signal.
    cost.nodeDelay = i < edges.length - 1 ? traffic.nodeDelaySeconds(edge, speed) : 0;
    if (previous) cost.turn = traffic.turnDelaySeconds(previous, edge, speed);
  } else {
    cost.nodeDelay = (edge.nodeDelayH ?? 0) * 3600;
    if (previous) cost.turn = inputs.turnCostHours(previous, edge) * 3600;
  }
  return cost.driving + cost.nodeDelay + cost.turn;
}

/** Seconds per edge of the route being priced; grows to the longest one. */
let perEdge = new Float64Array(1024);

/**
 * Prices a route edge by edge.
 *
 * @param edges - the route's edges, in order.
 * @param inputs - network state and the vehicle profile's speed cap.
 * @param arrivalEdge - the edge the vehicle arrives on, when the route starts
 *   at the end of an edge it is already driving. Charges the first turn, the
 *   same way the search does when it is given an arrival edge.
 */
export function priceRoute(
  edges: Edge[],
  inputs: EtaPricingInputs,
  arrivalEdge?: Edge
): RoutePricing {
  if (edges.length === 0) return EMPTY_PRICING;

  const count = edges.length;
  if (perEdge.length < count) perEdge = new Float64Array(count * 2);
  let drivingSeconds = 0;
  let nodeDelaySeconds = 0;
  let turnSeconds = 0;
  let learnedKm = 0;
  let totalKm = 0;
  let learnedSpeeds: Float32Array | null = null;
  for (let i = 0; i < count; i++) {
    const { distance } = edges[i];
    const learned = inputs.learnedSpeedKmh(edges[i]);
    perEdge[i] = priceEdge(edges, i, inputs, arrivalEdge, learned);
    drivingSeconds += cost.driving;
    nodeDelaySeconds += cost.nodeDelay;
    turnSeconds += cost.turn;
    totalKm += distance;
    if (learned !== undefined) {
      learnedKm += distance;
      learnedSpeeds ??= new Float32Array(count);
      learnedSpeeds[i] = learned;
    }
  }

  // Summed up from the end, so each mark is "everything from this edge on".
  const marks = new Float64Array(Math.ceil(count / STRETCH) + 1);
  let left = 0;
  for (let i = count - 1; i >= 0; i--) {
    left = perEdge[i] + left;
    if (i % STRETCH === 0) marks[i / STRETCH] = left;
  }

  const { weatherFactor } = inputs;
  return {
    edges,
    arrivalEdge,
    inputs,
    learnedSpeeds,
    marks,
    stretch: null,
    totalSeconds: left,
    breakdown: {
      drivingSeconds,
      nodeDelaySeconds,
      turnSeconds,
      weatherFactor,
      learnedDistanceShare: totalKm > 0 ? learnedKm / totalKm : 0,
    },
    pricedAtWeatherFactor: weatherFactor,
    pricedAtIncidentVersion: inputs.incidentVersion ?? 0,
    pricedAtTrafficVersion: inputs.trafficVersion ?? 0,
    pricedAtSpeedProfileVersion: inputs.speedProfileVersion ?? 0,
  };
}

/** The stretch of a route that edge `edgeIndex` is on, priced edge by edge. */
function stretchAt(pricing: RoutePricing, edgeIndex: number): PricedStretch {
  const index = Math.floor(edgeIndex / STRETCH);
  if (pricing.stretch?.index === index) return pricing.stretch;
  const { edges, inputs, arrivalEdge, learnedSpeeds, marks } = pricing;
  const stretch = pricing.stretch ?? {
    index,
    drivingSeconds: new Float64Array(STRETCH),
    secondsLeft: new Float64Array(STRETCH),
  };
  const first = index * STRETCH;
  // On from the next mark, in the order the marks were summed up in: any other
  // order would round differently.
  let left = marks[index + 1];
  for (let i = Math.min(first + STRETCH, edges.length) - 1; i >= first; i--) {
    left = priceEdge(edges, i, inputs, arrivalEdge, learnedSpeeds?.[i] || undefined) + left;
    stretch.drivingSeconds[i - first] = cost.driving;
    stretch.secondsLeft[i - first] = left;
  }
  stretch.index = index;
  pricing.stretch = stretch;
  return stretch;
}

/**
 * Seconds a way takes at free flow: no other traffic, no signals, no turns to
 * slow down for, dry roads.
 */
export function freeFlowSeconds(edges: Iterable<Edge>, profileMaxSpeed: number): number {
  let hours = 0;
  for (const { distance, freeFlowSpeed, maxSpeed } of edges) {
    hours += distance / Math.min(profileMaxSpeed, freeFlowSpeed ?? maxSpeed);
  }
  return hours * 3600;
}

/**
 * Seconds left from a vehicle's current place on its route.
 *
 * `edgeIndex` indexes `route.edges`; `progress` is the fraction [0, 1] already
 * covered on that edge. The part of the current edge already driven is
 * discounted from its DRIVING time only — the node delay and turn cost folded
 * into the seconds left are events at the edge's ends, not things
 * that accrue linearly along it. Pro-rating the whole per-edge figure would
 * make a vehicle appear to work off a red light it hasn't reached yet.
 *
 * Returns `undefined` when the vehicle isn't on a priced edge (no route, or it
 * hasn't been placed on the route yet) — a gap, never a fabricated number.
 */
export function remainingEtaSeconds(
  pricing: RoutePricing,
  edgeIndex: number,
  progress: number
): number | undefined {
  if (edgeIndex < 0 || edgeIndex >= pricing.edges.length) return undefined;
  const clamped = Math.min(Math.max(progress, 0), 1);
  const { drivingSeconds, secondsLeft } = stretchAt(pricing, edgeIndex);
  const i = edgeIndex % STRETCH;
  return Math.max(secondsLeft[i] - drivingSeconds[i] * clamped, 0);
}

export { EMPTY_PRICING };
export type { EtaBreakdown };
