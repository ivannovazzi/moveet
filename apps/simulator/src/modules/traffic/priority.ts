/**
 * Stop and give-way signs: who has to let whom pass. Only junctions signed in
 * OpenStreetMap and roundabouts have a rule; everywhere else vehicles just take
 * their turn onto the road ahead.
 */
import type { Edge, Node } from "../../types";
import { distanceToJunction } from "./signals";

/** An edge on which a vehicle has priority over the one at the sign. */
export interface PriorityEdge {
  edge: Edge;
  /** Metres from the end of the edge to the junction. */
  beyond: number;
}

export interface YieldRule {
  kind: "stop" | "give_way";
  edge: Edge;
  priority: PriorityEdge[];
}

/** Edges ending in each of `nodes`. */
export type IncomingEdges = (nodes: ReadonlySet<Node>) => Map<Node, Edge[]>;

/** How far (km) a sign may be from its junction. */
const SIGN_REACH_KM = 0.04;
/** How far back (m) traffic with priority is watched. */
const WATCH_M = 50;
/** Edges followed back per arm; OSM geometry cuts a street into short pieces. */
const WATCH_EDGES = 4;

const CLASS_RANK: Record<Edge["highway"], number> = {
  motorway: 6,
  trunk: 5,
  primary: 4,
  secondary: 3,
  tertiary: 2,
  unclassified: 1,
  residential: 1,
  living_street: 0,
};

/** The last edge before the junction a sign on `edge` belongs to. */
function arm(edge: Edge): Edge | null {
  if (distanceToJunction(edge, SIGN_REACH_KM) === Infinity) return null;
  let at = edge;
  while ((at.end.degree ?? at.end.connections.length) < 3) {
    at = at.end.connections.find((e) => e.end !== at.start) as Edge;
  }
  return at;
}

/** Builds the rule of every signed edge in `signed` that leads into a junction. */
export function buildYieldRules(signed: Edge[], incoming: IncomingEdges): YieldRule[] {
  // An untagged sign on a two-way street faces whoever is closer to the junction.
  const arrivals = new Map<Node, Edge[]>();
  for (const edge of signed) {
    const list = arrivals.get(edge.end);
    if (list) list.push(edge);
    else arrivals.set(edge.end, [edge]);
  }
  const facing = signed.filter((edge) => {
    if ((edge.end.degree ?? 0) >= 3) return true;
    const others = (arrivals.get(edge.end) as Edge[]).filter((e) => e !== edge);
    const ahead = distanceToJunction(edge, SIGN_REACH_KM);
    return others.every((other) => distanceToJunction(other, SIGN_REACH_KM) >= ahead);
  });

  const arms = facing.map(arm);
  const junctions = new Set<Node>();
  for (const last of arms) if (last) junctions.add(last.end);
  const into = incoming(junctions);

  const rules: YieldRule[] = [];
  facing.forEach((edge, i) => {
    const last = arms[i];
    if (!last) return;
    const others = (into.get(last.end) ?? []).filter((e) => e !== last && e.start !== last.start);
    // A sign on the junction node itself does not say which road it is for, and
    // every road into it carries it: the main one passes, and equal ones all stop.
    if (
      others.every((e) => e.control === edge.control) &&
      others.some((e) => CLASS_RANK[e.highway] < CLASS_RANK[edge.highway])
    ) {
      return;
    }
    const free = others.filter(
      (e) =>
        (e.control !== "stop" && e.control !== "give_way") ||
        CLASS_RANK[e.highway] > CLASS_RANK[edge.highway]
    );
    rules.push({
      kind: edge.control as YieldRule["kind"],
      edge,
      priority: free.map((e) => ({ edge: e, beyond: 0 })),
    });
  });

  // Follow every arm back a few edges, one scan of the network per level.
  let frontier = rules.flatMap((rule) => rule.priority.map((from) => ({ rule, from })));
  for (let level = 1; level < WATCH_EDGES && frontier.length > 0; level++) {
    const starts = new Set(frontier.map(({ from }) => from.edge.start));
    const before = incoming(starts);
    const next: typeof frontier = [];
    for (const { rule, from } of frontier) {
      const beyond = from.beyond + from.edge.distance * 1000;
      if (beyond > WATCH_M) continue;
      for (const edge of before.get(from.edge.start) ?? []) {
        if (edge.start === from.edge.end || edge === rule.edge) continue;
        const entry = { edge, beyond };
        rule.priority.push(entry);
        next.push({ rule, from: entry });
      }
    }
    frontier = next;
  }
  return rules;
}
