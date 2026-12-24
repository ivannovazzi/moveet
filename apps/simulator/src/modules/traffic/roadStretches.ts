import type { FeatureCollection, LineString } from "geojson";
import type { DriveSide } from "../pathfinding/turns";
import type { Edge } from "../../types";
import { SLICE_MASK } from "../../utils/sliced";
import { nodeKey } from "../roadnetwork/GraphBuilder";
import { bearingDifference } from "./signals";

/**
 * How long a stretch is meant to be, m. Long enough for a few vehicles to share
 * one, short enough for the tail of a jam to be seen where it is.
 */
const STRETCH_M = 250;
/** A signal ends a stretch that is at least this long. */
const MIN_BLOCK_M = 120;
/** A road goes on where it bends less than this. */
const SAME_ROAD_DEG = 50;

/** Classes that always have a state, links included. Others only while there is news of them. */
const MAIN_CLASSES: ReadonlySet<string> = new Set([
  "motorway",
  "trunk",
  "primary",
  "secondary",
  "tertiary",
]);

/** Main roads that touch no other and are shorter than this together are no main road, m. */
const MIN_MAIN_M = 300;

/** What cutting a map into stretches needs to know about it. */
export interface StretchNetwork {
  getFeatures(): FeatureCollection;
  getEdge(id: string): Edge | undefined;
  getConnectedEdges(edge: Edge): Edge[];
  readonly edgeCount: number;
  edgeIndexOf(edge: Edge): number;
  edgeAt(index: number): Edge | undefined;
}

/**
 * A map cut into stretches of road: some hundred metres of one direction, over
 * the ends of OSM ways where the road simply goes on.
 */
export interface RoadStretches {
  count: number;
  /** Stretch of each edge by `edgeIndexOf`, or -1. */
  ofEdge: Int32Array;
  /** The edges of each stretch in driving order. */
  edges: Edge[][];
  /** The stretch before and after this one on the same road, or -1. */
  previous: Int32Array;
  next: Int32Array;
  /** 1 for a main road, except odd bits of one that lead nowhere. */
  main: Uint8Array;
  /** Where a stretch is on the map: `[way, from, to]`, see `TrafficRoad`. */
  pieces: Array<Array<[way: number, from: number, to: number]>>;
  /** Number of ways the pieces refer to. */
  ways: number;
  /** The side traffic keeps to, told by which way the roundabouts turn; null without any. */
  driveSide: DriveSide | null;
}

/** Cuts the map into stretches. A generator, so a big city can be done in slices. */
export function* cutIntoStretches(network: StretchNetwork): Generator<void, RoadStretches> {
  const { features } = network.getFeatures();
  const { edgeCount } = network;

  // Where every edge is on its way, and which way round it is driven.
  const wayOf = new Int32Array(edgeCount).fill(-1);
  const fromVertex = new Int32Array(edgeCount);
  const step = new Int8Array(edgeCount);
  let clockwise = 0;
  let seen = 0;
  for (let way = 0; way < features.length; way++) {
    const { properties, geometry } = features[way];
    const { coordinates } = geometry as LineString;
    if (properties?.junction === "roundabout") clockwise += turnsClockwise(coordinates) ? 1 : -1;
    let key = nodeKey(coordinates[0][1], coordinates[0][0]);
    for (let i = 1; i < coordinates.length; i++) {
      const start = key;
      key = nodeKey(coordinates[i][1], coordinates[i][0]);
      for (const [id, from, direction] of [
        [`${start}-${key}`, i - 1, 1],
        [`${key}-${start}`, i, -1],
      ] as const) {
        const edge = network.getEdge(id);
        // Two ways over the same nodes make one road; it belongs to one of them.
        if (!edge || edge.streetId !== properties?.streetId) continue;
        const index = network.edgeIndexOf(edge);
        if (index < 0 || wayOf[index] !== -1) continue;
        wayOf[index] = way;
        fromVertex[index] = from;
        step[index] = direction;
      }
      if ((++seen & SLICE_MASK) === 0) yield;
    }
  }

  // Where each edge's road goes on. Two edges are linked if each is the other's
  // straightest neighbour, so a road never forks.
  const after = new Int32Array(edgeCount).fill(-1);
  const before = new Int32Array(edgeCount).fill(-1);
  const bendBefore = new Float32Array(edgeCount);
  for (let index = 0; index < edgeCount; index++) {
    if ((index & SLICE_MASK) === 0) yield;
    if (wayOf[index] === -1) continue;
    const edge = network.edgeAt(index) as Edge;
    let best = -1;
    let bestBend = SAME_ROAD_DEG;
    for (const candidate of network.getConnectedEdges(edge)) {
      const other = network.edgeIndexOf(candidate);
      if (other < 0 || wayOf[other] === -1) continue;
      if (
        features[wayOf[other]].properties?.highway !== features[wayOf[index]].properties?.highway
      ) {
        continue;
      }
      // A road keeps its name rather than its bearing.
      const bend =
        bearingDifference(edge.bearing, candidate.bearing) +
        (candidate.name === edge.name ? 0 : SAME_ROAD_DEG / 2);
      if (bend < bestBend) {
        best = other;
        bestBend = bend;
      }
    }
    if (best === -1 || (before[best] !== -1 && bendBefore[best] <= bestBend)) continue;
    if (before[best] !== -1) after[before[best]] = -1;
    before[best] = index;
    bendBefore[best] = bestBend;
    after[index] = best;
  }

  const ofEdge = new Int32Array(edgeCount).fill(-1);
  const edges: Edge[][] = [];
  const pieces: RoadStretches["pieces"] = [];
  const main: number[] = [];
  const previous: number[] = [];
  const next: number[] = [];

  const addRoad = (first: number): void => {
    const road: number[] = [];
    for (let at = first; at !== -1 && ofEdge[at] === -1; at = after[at]) {
      ofEdge[at] = 0;
      road.push(at);
    }
    const isLoop = after[road[road.length - 1]] === first && road.length > 1;
    const from = edges.length;
    for (const stretch of divide(road, network)) {
      const id = edges.length;
      for (const at of stretch) ofEdge[at] = id;
      edges.push(stretch.map((at) => network.edgeAt(at) as Edge));
      pieces.push(piecesOf(stretch, wayOf, fromVertex, step));
      const highway = String(features[wayOf[stretch[0]]].properties?.highway ?? "");
      main.push(MAIN_CLASSES.has(highway.replace("_link", "")) ? 1 : 0);
      previous.push(id > from ? id - 1 : -1);
      next.push(id + 1);
    }
    const last = edges.length - 1;
    next[last] = isLoop && last > from ? from : -1;
    if (isLoop && last > from) previous[from] = last;
  };
  // Roads with a beginning first; what is left then are rings.
  for (const ring of [false, true]) {
    for (let index = 0; index < edgeCount; index++) {
      if ((index & SLICE_MASK) === 0) yield;
      if (wayOf[index] === -1 || ofEdge[index] !== -1) continue;
      if (ring || before[index] === -1) addRoad(index);
    }
  }

  yield;
  dropIslands(edges, main);

  return {
    count: edges.length,
    ofEdge,
    edges,
    previous: Int32Array.from(previous),
    next: Int32Array.from(next),
    main: Uint8Array.from(main),
    pieces,
    ways: features.length,
    driveSide: clockwise === 0 ? null : clockwise > 0 ? "left" : "right",
  };
}

/**
 * Clears the mark of main roads that are only a few metres in the middle of small
 * ones, such as a turning lane tagged as a link: coloured, they mean nothing.
 */
function dropIslands(edges: Edge[][], main: number[]): void {
  const parent = edges.map((_, stretch) => stretch);
  const rootOf = (stretch: number): number => {
    let root = stretch;
    while (parent[root] !== root) root = parent[root] = parent[parent[root]];
    return root;
  };
  const at = new Map<Edge["start"], number>();
  for (let stretch = 0; stretch < edges.length; stretch++) {
    if (main[stretch] === 0) continue;
    for (const edge of edges[stretch]) {
      for (const node of [edge.start, edge.end]) {
        const other = at.get(node);
        if (other === undefined) at.set(node, stretch);
        else parent[rootOf(stretch)] = rootOf(other);
      }
    }
  }
  const length = new Float64Array(edges.length);
  for (let stretch = 0; stretch < edges.length; stretch++) {
    if (main[stretch] === 0) continue;
    const root = rootOf(stretch);
    for (const edge of edges[stretch]) length[root] += edge.distance * 1000;
  }
  for (let stretch = 0; stretch < edges.length; stretch++) {
    if (main[stretch] === 1 && length[rootOf(stretch)] < MIN_MAIN_M) main[stretch] = 0;
  }
}

/** Cuts a road at its signals, and what lies between them into equal parts. */
function* divide(road: number[], network: StretchNetwork): Generator<number[]> {
  const lengthOf = (index: number) => (network.edgeAt(index) as Edge).distance * 1000;
  let block: number[] = [];
  let length = 0;
  for (let i = 0; i < road.length; i++) {
    block.push(road[i]);
    length += lengthOf(road[i]);
    const atSignal = network.edgeAt(road[i])?.control === "signal" && length >= MIN_BLOCK_M;
    if (!atSignal && i < road.length - 1) continue;

    const parts = Math.max(1, Math.round(length / STRETCH_M));
    let part: number[] = [];
    let covered = 0;
    let done = 0;
    for (const index of block) {
      part.push(index);
      covered += lengthOf(index);
      // Rounded, so an edge goes to the part most of it lies in.
      if (covered + lengthOf(index) / 2 >= ((done + 1) * length) / parts && done < parts - 1) {
        yield part;
        part = [];
        // One long edge can be several parts.
        done = Math.max(done + 1, Math.round((covered / length) * parts));
      }
    }
    if (part.length > 0) yield part;
    block = [];
    length = 0;
  }
}

function piecesOf(
  stretch: number[],
  wayOf: Int32Array,
  fromVertex: Int32Array,
  step: Int8Array
): Array<[number, number, number]> {
  const pieces: Array<[number, number, number]> = [];
  let last: [number, number, number] | null = null;
  let lastStep = 0;
  for (const index of stretch) {
    const from = fromVertex[index];
    const to = from + step[index];
    if (last && last[0] === wayOf[index] && last[2] === from && lastStep === step[index]) {
      last[2] = to;
    } else {
      last = [wayOf[index], from, to];
      lastStep = step[index];
      pieces.push(last);
    }
  }
  return pieces;
}

function turnsClockwise(ring: number[][]): boolean {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    area += (x1 - ring[0][0]) * (y2 - ring[0][1]) - (x2 - ring[0][0]) * (y1 - ring[0][1]);
  }
  return area < 0;
}
