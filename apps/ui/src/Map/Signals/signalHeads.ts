/**
 * One signal head per approach of a junction: where it stands, which way it
 * faces, which phase it shows. Pure geometry, apart from the layer.
 */
import type { SignalDTO, SignalsDTO, SignalUpdate } from "@moveet/shared-types";
import type { RoadNetwork } from "@/types";
import {
  distanceToKerb,
  type LngLat,
  type Meters,
  type Road,
  roadsAround,
  toLngLat,
  toMeters,
} from "./roadsAround";

/** Its distance from the edge of the road, metres, and the least from any other road. */
const OFF_ROAD_M = 1.2;
const CLEAR_M = 0.8;

/**
 * Where the first vehicle waits: its front is drawn this far from the road that
 * crosses, and never further than so much from the node. As `LanePositions` in the
 * simulator has it, so that vehicles stop at the light.
 */
const WAIT = { gap: 1, most: 8, crossing: 0.5 };
/** How much further back a light may stand to be clear of every road, metres. */
const BACK_M = 10;
const BACK_STEP_M = 0.5;

/** Two ends of roads this close are the same node, metres. */
const SAME_NODE_M = 0.05;
/** How far ahead of a stop line of its own the junction is looked for, metres. */
const JUNCTION_AHEAD_M = 40;

export type SignalColor = "red" | "amber" | "green";
export const SIGNAL_TOKENS: Record<SignalColor, string> = {
  red: "var(--color-status-error)",
  amber: "var(--color-status-warn)",
  green: "var(--color-status-ok)",
};

export interface SignalHead {
  id: string;
  signalId: string;
  phase: number;
  /** `[lng, lat]` of the stop line, and the unit vector of travel, east and north. */
  stopLine: [number, number];
  heading: [number, number];
  /** 1 if the kerb of its lane is to the right, -1 if it is to the left. */
  side: number;
  /** From the middle of the road to where it stands on that side of it, metres. */
  aside: number;
  /** How far before the end of the edge it stands, metres. */
  setback: number;
}

const touches = ([x, y]: Meters, [x0, y0]: Meters = [0, 0]) =>
  Math.hypot(x - x0, y - y0) < SAME_NODE_M;

/**
 * How far before the end of its edge a head stands. A node in the middle of a
 * junction has roads crossing in it, and vehicles wait before those. One without is
 * a stop line itself, or a pedestrian crossing: there the light is at the node.
 */
function placeOf(
  head: Omit<SignalHead, "setback">,
  roads: readonly Road[]
): Pick<SignalHead, "setback" | "aside"> {
  const [east, north] = head.heading;
  let wait = 0;
  for (const { from, to, halfWidth } of roads) {
    if (!touches(from) && !touches(to)) continue;
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const across = Math.abs(east * dy - north * dx) / (Math.hypot(dx, dy) || 1);
    if (across >= WAIT.crossing) wait = Math.max(wait, halfWidth + WAIT.gap);
  }
  wait = Math.min(wait, WAIT.most);

  // Roads that meet at an angle, or run side by side, can leave no kerb right there.
  // Then it stands further back, further out, or on the other side of its road.
  let best = { setback: wait, aside: head.aside, clear: Number.NEGATIVE_INFINITY };
  for (const aside of [head.aside, head.aside + 2, head.aside + 4, -head.aside]) {
    for (let setback = wait; setback <= wait + BACK_M; setback += BACK_STEP_M) {
      const at = asideOf({ ...head, aside, setback });
      const clear = roads.reduce(
        (least, road) => Math.min(least, distanceToKerb(at, road)),
        CLEAR_M
      );
      if (clear > best.clear) best = { setback, aside, clear };
      if (clear >= CLEAR_M) return { setback, aside };
    }
  }
  const { setback, aside } = best;
  return { setback, aside };
}

/** So far before the end of the edge, beside the road: metres from that end. */
function asideOf({ heading: [east, north], side, aside, setback }: SignalHead): Meters {
  return [-east * setback + north * side * aside, -north * setback - east * side * aside];
}

/** An edge id is `lat,lng-lat,lng`: where it starts, and its end at the stop line. */
const EDGE_ID = /^(-?[\d.]+),(-?[\d.]+)-(-?[\d.]+),(-?[\d.]+)$/;

function parseEdge(edgeId: string): { from: [number, number]; to: [number, number] } | null {
  const parts = EDGE_ID.exec(edgeId)?.slice(1).map(Number);
  if (!parts?.every(Number.isFinite)) return null;
  const [fromLat, fromLng, toLat, toLng] = parts;
  return { from: [fromLat, fromLng], to: [toLat, toLng] };
}

export function signalHeads(
  signals: readonly SignalDTO[],
  driveSide: SignalsDTO["driveSide"],
  network: RoadNetwork
): SignalHead[] {
  const heads: Omit<SignalHead, "setback">[] = [];
  for (const signal of signals) {
    for (const { edgeId, phase, roadWidthMeters } of signal.approaches) {
      const edge = parseEdge(edgeId);
      if (!edge) continue;
      const { from, to } = edge;
      const east = (to[1] - from[1]) * Math.cos((to[0] * Math.PI) / 180);
      const north = to[0] - from[0];
      const length = Math.hypot(east, north);
      if (length === 0) continue;
      heads.push({
        id: `${signal.id}|${edgeId}`,
        signalId: signal.id,
        phase,
        stopLine: [to[1], to[0]],
        heading: [east / length, north / length],
        side: driveSide === "right" ? 1 : -1,
        aside: roadWidthMeters / 2 + OFF_ROAD_M,
      });
    }
  }
  const roads = roadsAround(
    heads.map(({ stopLine }) => stopLine),
    network
  );
  return heads.map((head, i) => ({ ...head, ...placeOf(head, roads[i]) }));
}

/** Where a head stands: where the first vehicle waits, at the kerb of its lane. */
export function headPosition(head: SignalHead): LngLat {
  return toLngLat(asideOf(head), head.stopLine);
}

/**
 * The middle of the junction of each signal, `[lng, lat]`. Some are mapped on the
 * stop line of one road, before the junction, which is then the first one ahead.
 */
export function signalJunctions(
  signals: readonly SignalDTO[],
  heads: readonly SignalHead[],
  network: RoadNetwork
): LngLat[] {
  const places = signals.map(({ position: [lat, lng] }): LngLat => [lng, lat]);
  const roads = roadsAround(places, network);
  const headsOf = new Map<string, SignalHead[]>();
  for (const head of heads) {
    headsOf.set(head.signalId, [...(headsOf.get(head.signalId) ?? []), head]);
  }
  return places.map((place, i) => {
    const ends = roads[i].flatMap(({ from, to }) => [from, to]);
    const isJunction = (at: Meters) => ends.filter((end) => touches(end, at)).length >= 3;
    const own = headsOf.get(signals[i].id) ?? [];
    const lines = own.map(({ stopLine }) => toMeters(stopLine, place));
    if (own.length === 0 || lines.some(isJunction)) return place;
    let nearest: { at: Meters; distance: number } | null = null;
    for (const end of ends) {
      const distance = Math.max(
        ...own.map(({ heading: [east, north] }, k) => {
          const [dx, dy] = [end[0] - lines[k][0], end[1] - lines[k][1]];
          const length = Math.hypot(dx, dy);
          return (east * dx + north * dy) / length > 0.75 ? length : Number.POSITIVE_INFINITY;
        })
      );
      if (distance > (nearest?.distance ?? JUNCTION_AHEAD_M) || !isJunction(end)) continue;
      nearest = { at: end, distance };
    }
    return nearest ? toLngLat(nearest.at, place) : place;
  });
}

/** Degrees counterclockwise that turn a head drawn pointing north to its approach. */
export function headAngle({ heading: [east, north] }: SignalHead): number {
  return (Math.atan2(north, east) * 180) / Math.PI - 90;
}

export type SignalStates = ReadonlyMap<string, string>;

const COLORS: Record<string, SignalColor> = { G: "green", Y: "amber", R: "red" };

/** What a head shows. Red for a state that is not known, as a dark signal would be. */
export function headColor(head: SignalHead, states: SignalStates): SignalColor {
  return COLORS[states.get(head.signalId)?.[head.phase] ?? ""] ?? "red";
}

/** `states` with `updates` applied; the same map when they change nothing. */
export function applyUpdates(states: SignalStates, updates: readonly SignalUpdate[]): SignalStates {
  const changed = updates.filter(([id, state]) => states.has(id) && states.get(id) !== state);
  return changed.length === 0 ? states : new Map([...states, ...changed]);
}
