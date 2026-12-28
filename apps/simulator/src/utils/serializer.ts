import type { LaneOffset, StandingReason, VehicleDirection } from "@moveet/shared-types";
import type { Vehicle, VehicleDTO, Route, Edge, Node } from "../types";

/** How high up a vehicle is, in metres to 0.1, or undefined on a map without heights. */
export function altitudeOf({ currentEdge, progress }: Vehicle): number | undefined {
  const from = currentEdge.start.altitude;
  const to = currentEdge.end.altitude;
  if (from === undefined || to === undefined) return undefined;
  return Math.round((from + (to - from) * progress) * 10) / 10;
}

/**
 * Internal `Vehicle` -> wire `VehicleDTO`.
 *
 * `etaSeconds` is passed in rather than derived here because route pricing
 * lives in `RouteManager` (see `modules/eta.ts`) and this module must stay a
 * pure shape conversion with no module graph behind it. Callers that have no
 * route context simply omit it, and the field is then absent from the wire.
 */
export function serializeVehicle(
  vehicle: Vehicle,
  fleetId?: string,
  etaSeconds?: number,
  laneOffset?: LaneOffset,
  standing?: StandingReason
): VehicleDTO {
  const dto: VehicleDTO = {
    id: vehicle.id,
    name: vehicle.name,
    type: vehicle.type,
    position: vehicle.position,
    speed: vehicle.speed,
    heading: vehicle.bearing,
    fleetId,
  };
  const altitude = altitudeOf(vehicle);
  if (altitude !== undefined) dto.altitude = altitude;
  if (laneOffset) dto.laneOffset = laneOffset;
  if (etaSeconds !== undefined) dto.etaSeconds = etaSeconds;
  if (standing) dto.standing = standing;
  return dto;
}

/**
 * The wire forms made so far, by graph node and edge. A route on a large map has
 * hundreds of edges, and with a copy per route a large fleet does not fit into
 * memory. An edge never changes once its graph is built, so all routes over it
 * share one form, and the forms of a map that is gone go with it.
 */
const wireNodes = new WeakMap<Node, Node>();
const wireEdges = new WeakMap<Edge, Edge>();

/**
 * Lean wire form of a route node: only the fields clients consume
 * (`id`, `coordinates`, optional `trafficSignal`), NOT the `connections`
 * adjacency graph, which is circular and never serialized.
 */
function serializeRouteNode(node: Node): Node {
  let dto = wireNodes.get(node);
  if (dto) return dto;
  dto = {
    id: node.id,
    coordinates: node.coordinates,
    // `connections` is required on Node but must be empty on the wire (the full
    // adjacency graph is circular and clients never read it).
    connections: [],
  };
  if (node.trafficSignal !== undefined) dto.trafficSignal = node.trafficSignal;
  wireNodes.set(node, Object.freeze(dto));
  return dto;
}

/** Lean wire form of a route edge, with {@link serializeRouteNode} endpoints. */
function serializeRouteEdge(edge: Edge): Edge {
  let dto = wireEdges.get(edge);
  if (dto) return dto;
  dto = {
    id: edge.id,
    streetId: edge.streetId,
    start: serializeRouteNode(edge.start),
    end: serializeRouteNode(edge.end),
    distance: edge.distance,
    bearing: edge.bearing,
    highway: edge.highway,
    maxSpeed: edge.maxSpeed,
    surface: edge.surface,
    oneway: edge.oneway,
  };
  if (edge.name !== undefined) dto.name = edge.name;
  if (edge.lanes !== undefined) dto.lanes = edge.lanes;
  if (edge.capacity !== undefined) dto.capacity = edge.capacity;
  if (edge.smoothnessFactor !== undefined) dto.smoothnessFactor = edge.smoothnessFactor;
  wireEdges.set(edge, Object.freeze(dto));
  return dto;
}

/**
 * A route in its lean, non-circular wire form. Its edges are shared with every
 * other route over them and frozen: copy one before changing it.
 */
export function serializeRoute(route: Route): Route {
  return { edges: route.edges.map(serializeRouteEdge), distance: route.distance };
}

/** The same direction without its route's edges, which are nearly all of its size. */
export function withoutEdges(direction: VehicleDirection): VehicleDirection {
  return { ...direction, route: { ...direction.route, edges: [] } };
}
