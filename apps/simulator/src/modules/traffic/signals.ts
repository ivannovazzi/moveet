/**
 * Traffic signals: which approaches a signal holds, and when.
 *
 * OpenStreetMap says where signals are, never how they are timed, so the plan
 * is derived from the road geometry. It is a plain fixed-time plan:
 *
 *  1. Signal nodes close to each other are one intersection (a dual carriageway
 *     crossing has two or four of them) and share one controller.
 *  2. An approach is an edge driving INTO the intersection. Edges between two
 *     signal nodes of one controller, and edges leaving through the opposite
 *     stop line, are not held: whoever got past the first stop line clears the
 *     junction.
 *  3. Approaches are split by axis into the main road (the highest road class)
 *     and the cross street, which get alternating greens, sized by class.
 *  4. The cycle starts at a random offset, so signals along a street are not
 *     synchronised.
 *
 * A state is a function of the simulated time alone: nothing is stepped, and any
 * number of vehicles can read it in any order.
 */
import type { Edge, HighwayType, Node } from "../../types";
import type { Rng } from "../../utils/rng";
import { calculateDistance } from "../../utils/helpers";

export type SignalColor = "G" | "Y" | "R";

export interface SignalPhase {
  /** Seconds into the cycle at which the green starts. */
  start: number;
  green: number;
  amber: number;
}

export interface SignalApproach {
  controller: SignalController;
  /** Index into {@link SignalController.phases}. */
  phase: number;
  /** The edge whose end is the stop line. */
  edge: Edge;
  /** Vehicles standing in the queue of this stop line now. */
  queue: number;
}

export interface SignalController {
  /** The id of its first signal node. */
  id: string;
  position: [number, number];
  /** Seconds. */
  cycle: number;
  /** Seconds the cycle is shifted by. */
  offset: number;
  phases: SignalPhase[];
  approaches: SignalApproach[];
}

/** Signal nodes at most this far apart (km) belong to one intersection. */
const CLUSTER_KM = 0.03;
/** Furthest (km) an earlier stop line of the same intersection is looked for. */
const INTERIOR_KM = 0.045;
/** How far (km) from a stop line on an open road its junction may be. */
const JUNCTION_REACH_KM = 0.04;
/** Largest angle (degrees) at which two directions still count as the same. */
const ALIGNED_DEG = 40;

const CYCLE_S = 90;
/** Mid-block signals exist for pedestrians only: a shorter cycle, mostly green. */
const PEDESTRIAN_CYCLE_S = 60;
const PEDESTRIAN_RED_S = 18;
/** Everybody red between two phases, so the junction clears. */
const ALL_RED_S = 2;
/** Bounds on the main road's share of the green time. */
const MIN_SHARE = 0.35;
const MAX_SHARE = 0.65;

const CLASS_WEIGHT: Record<HighwayType, number> = {
  motorway: 4,
  trunk: 4,
  primary: 3,
  secondary: 2.5,
  tertiary: 1.8,
  unclassified: 1.3,
  residential: 1.3,
  living_street: 1,
};

/** Deceleration (m/s²) amber is timed for, and the hardest braking for an amber. */
export const AMBER_DECEL = 3;

/** Amber long enough for a vehicle that cannot stop to pass: 1 s + v / 2b. */
function amberSeconds(edges: Edge[]): number {
  let fastest = 0;
  for (const edge of edges) fastest = Math.max(fastest, edge.maxSpeed / 3.6);
  const seconds = Math.ceil((1 + fastest / (2 * AMBER_DECEL)) * 2) / 2;
  return Math.min(6, Math.max(3, seconds));
}

/** Smallest angle between two bearings, 0-180. */
export function bearingDifference(a: number, b: number): number {
  const raw = Math.abs(a - b) % 360;
  return raw > 180 ? 360 - raw : raw;
}

function bearing(from: [number, number], to: [number, number]): number {
  const dy = to[0] - from[0];
  const dx = (to[1] - from[1]) * Math.cos((from[0] * Math.PI) / 180);
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

/** Kilometres from the end of `edge`, driving on along the same road, to the next junction. */
export function distanceToJunction(edge: Edge, reach: number): number {
  let at = edge;
  let travelled = 0;
  while (travelled <= reach) {
    if ((at.end.degree ?? at.end.connections.length) >= 3) return travelled;
    const onward: Edge | undefined = at.end.connections.find((e) => e.end !== at.start);
    if (!onward) break;
    travelled += onward.distance;
    at = onward;
  }
  return Infinity;
}

/** Groups nodes no further apart than `CLUSTER_KM` from another one of the group. */
function clusterNodes(nodes: Node[]): Node[][] {
  const parent = nodes.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  // Cells of at least the cluster distance, so a neighbour is in the same or an
  // adjacent one. A degree of longitude shrinks with the latitude.
  const cellLat = CLUSTER_KM / 110;
  const widest = nodes.reduce((max, n) => Math.max(max, Math.abs(n.coordinates[0])), 0);
  const cellLon = cellLat / Math.max(0.05, Math.cos((Math.min(widest, 85) * Math.PI) / 180));
  const cells = new Map<string, number[]>();
  nodes.forEach((node, i) => {
    const row = Math.floor(node.coordinates[0] / cellLat);
    const col = Math.floor(node.coordinates[1] / cellLon);
    for (let r = row - 1; r <= row + 1; r++) {
      for (let c = col - 1; c <= col + 1; c++) {
        for (const j of cells.get(`${r},${c}`) ?? []) {
          if (calculateDistance(node.coordinates, nodes[j].coordinates) <= CLUSTER_KM) {
            parent[root(i)] = root(j);
          }
        }
      }
    }
    const key = `${row},${col}`;
    const cell = cells.get(key);
    if (cell) cell.push(i);
    else cells.set(key, [i]);
  });
  const groups = new Map<number, Node[]>();
  nodes.forEach((node, i) => {
    const r = root(i);
    const group = groups.get(r);
    if (group) group.push(node);
    else groups.set(r, [node]);
  });
  return [...groups.values()];
}

/** Whether `edge` leaves the intersection, or crosses it, rather than arriving at it. */
function isInside(edge: Edge, cluster: Node[]): boolean {
  const { coordinates: stopLine } = edge.end;
  for (const other of cluster) {
    if (other === edge.end) continue;
    if (other === edge.start) return true;
    const span = calculateDistance(other.coordinates, stopLine);
    if (span > INTERIOR_KM) continue;
    if (calculateDistance(other.coordinates, edge.start.coordinates) >= span) continue;
    if (bearingDifference(bearing(other.coordinates, stopLine), edge.bearing) <= ALIGNED_DEG) {
      return true;
    }
  }
  return false;
}

/**
 * On an open road (a stop line drawn before the junction) a signal faces the
 * traffic heading for the junction. Between two junctions, or with none near,
 * it faces both ways.
 */
function facesAway(edge: Edge, arrivals: Edge[]): boolean {
  if ((edge.end.degree ?? 0) >= 3) return false;
  const opposite = arrivals.find((e) => e !== edge && e.end === edge.end);
  if (!opposite) return false;
  const ahead = distanceToJunction(edge, JUNCTION_REACH_KM);
  const behind = distanceToJunction(opposite, JUNCTION_REACH_KM);
  return behind < ahead;
}

function plan(approaches: Edge[]): Pick<SignalController, "cycle" | "phases"> & {
  phaseOf: number[];
} {
  let main = approaches[0];
  for (const edge of approaches) {
    if (CLASS_WEIGHT[edge.highway] > CLASS_WEIGHT[main.highway]) main = edge;
  }
  const phaseOf = approaches.map((edge) => {
    const angle = bearingDifference(edge.bearing, main.bearing);
    return Math.min(angle, 180 - angle) <= 45 ? 0 : 1;
  });
  const groups = [0, 1].map((phase) => approaches.filter((_, i) => phaseOf[i] === phase));
  const amber = [amberSeconds(groups[0]), amberSeconds(groups[1])];

  if (groups[1].length === 0) {
    const atJunction = approaches.some(
      (edge) => distanceToJunction(edge, JUNCTION_REACH_KM) !== Infinity
    );
    if (!atJunction) {
      const green = PEDESTRIAN_CYCLE_S - PEDESTRIAN_RED_S - amber[0];
      return {
        cycle: PEDESTRIAN_CYCLE_S,
        phases: [{ start: 0, green, amber: amber[0] }],
        phaseOf,
      };
    }
  }
  const weight = groups.map((group) =>
    group.length === 0
      ? CLASS_WEIGHT.residential
      : Math.max(...group.map((edge) => CLASS_WEIGHT[edge.highway]))
  );
  const share = Math.min(MAX_SHARE, Math.max(MIN_SHARE, weight[0] / (weight[0] + weight[1])));
  const usable = CYCLE_S - amber[0] - amber[1] - 2 * ALL_RED_S;
  const mainGreen = Math.round(usable * share);
  const phases: SignalPhase[] = [{ start: 0, green: mainGreen, amber: amber[0] }];
  if (groups[1].length > 0) {
    phases.push({
      start: mainGreen + amber[0] + ALL_RED_S,
      green: usable - mainGreen,
      amber: amber[1],
    });
  }
  return { cycle: CYCLE_S, phases, phaseOf };
}

/**
 * Builds the controllers for every edge whose end carries a signal. The result
 * does not depend on the order of `arrivals`; `random` is drawn from once per
 * controller, in id order.
 */
export function buildSignals(arrivals: Edge[], random: Rng): SignalController[] {
  const byNode = new Map<Node, Edge[]>();
  for (const edge of [...arrivals].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const list = byNode.get(edge.end);
    if (list) list.push(edge);
    else byNode.set(edge.end, [edge]);
  }
  const nodes = [...byNode.keys()].sort((a, b) => (a.id < b.id ? -1 : 1));
  const controllers: SignalController[] = [];
  for (const cluster of clusterNodes(nodes)) {
    const all = cluster.flatMap((node) => byNode.get(node) as Edge[]);
    const held = all.filter((edge) => !isInside(edge, cluster) && !facesAway(edge, all));
    if (held.length === 0) continue;
    const { cycle, phases, phaseOf } = plan(held);
    const controller: SignalController = {
      id: cluster[0].id,
      position: [
        cluster.reduce((sum, n) => sum + n.coordinates[0], 0) / cluster.length,
        cluster.reduce((sum, n) => sum + n.coordinates[1], 0) / cluster.length,
      ],
      cycle,
      offset: random.next() * cycle,
      phases,
      approaches: [],
    };
    controller.approaches = held.map((edge, i) => ({
      controller,
      phase: phaseOf[i],
      edge,
      queue: 0,
    }));
    controllers.push(controller);
  }
  return controllers;
}

/** The colour `phase` shows at simulated time `nowMs`. */
export function signalColor(
  controller: SignalController,
  phase: number,
  nowMs: number
): SignalColor {
  const { cycle, offset, phases } = controller;
  const { start, green, amber } = phases[phase];
  const into = (((nowMs / 1000 + offset - start) % cycle) + cycle) % cycle;
  if (into < green) return "G";
  return into < green + amber ? "Y" : "R";
}

/** One letter per phase, e.g. `GR`: the main road is green, the cross street red. */
export function signalState(controller: SignalController, nowMs: number): string {
  let state = "";
  for (let i = 0; i < controller.phases.length; i++) state += signalColor(controller, i, nowMs);
  return state;
}

/** Seconds of the cycle in which a vehicle arriving at the stop line has to wait. */
export function redSeconds(approach: SignalApproach): number {
  const { cycle, phases } = approach.controller;
  const { green, amber } = phases[approach.phase];
  // Half the amber is still used by vehicles too close to stop.
  return cycle - green - amber / 2;
}
