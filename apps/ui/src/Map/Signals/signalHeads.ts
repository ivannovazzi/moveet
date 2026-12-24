/**
 * One signal head per approach of a junction: where it stands, which way it
 * faces, which phase it shows. Pure geometry, apart from the layer.
 */
import type { SignalDTO, SignalsDTO, SignalUpdate } from "@moveet/shared-types";

const METERS_PER_DEGREE = 111_320;

/** How far a head stands from the stop line, and at least from the road's centre line. */
const SETBACK = { meters: 9, pixels: 14 };
const MIN_ASIDE_PX = 9;
/** Its distance from the edge of the road, metres. */
const OFF_ROAD_M = 1.2;

export type SignalColor = "red" | "amber" | "green";

export interface SignalHead {
  id: string;
  signalId: string;
  phase: number;
  /** `[lng, lat]` of the stop line, and the unit vector of travel, east and north. */
  stopLine: [number, number];
  heading: [number, number];
  /** 1 if the kerb of its lane is to the right, -1 if it is to the left. */
  side: number;
  /** From the middle of the road to where it stands beside it, metres. */
  aside: number;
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
  driveSide: SignalsDTO["driveSide"]
): SignalHead[] {
  const heads: SignalHead[] = [];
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
  return heads;
}

/**
 * Where to draw a head: before the stop line and at the kerb of its lane, so that
 * it covers neither the vehicles that wait nor the other approaches. At least so many
 * pixels, because from further out the metres come to nothing.
 */
export function headPosition(
  { stopLine: [lng, lat], heading: [east, north], side, aside: beside }: SignalHead,
  metersPerPixel: number
): [number, number] {
  const back = Math.max(SETBACK.meters, SETBACK.pixels * metersPerPixel);
  const aside = side * Math.max(beside, MIN_ASIDE_PX * metersPerPixel);
  const eastMeters = -east * back + north * aside;
  const northMeters = -north * back - east * aside;
  return [
    lng + eastMeters / (METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180)),
    lat + northMeters / METERS_PER_DEGREE,
  ];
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
