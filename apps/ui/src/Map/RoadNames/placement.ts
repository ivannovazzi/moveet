/**
 * Where street names go: fixed spots on the centre line of their roads.
 *
 * A spot is found once, from the roads alone, and belongs to a zoom from which
 * it shows (`minZoom`). From there in it always shows: text grows slower than
 * the map, so a name that has room and touches nothing at one zoom does so at
 * every closer one. Closer zooms only add names between those that exist.
 * Nothing here knows the view, so neither panning nor zooming can move a name.
 *
 * All lengths are in world units, the map's plane at zoom 0 (512 across). A
 * pixel is `1 / 2 ** zoom` of them anywhere on the map.
 *
 * Runs in a worker: a large network has a hundred thousand pieces of road.
 */

type Point = [number, number];

const WORLD = 512;

export function toWorld(lng: number, lat: number): Point {
  const phi = (lat * Math.PI) / 180;
  return [
    ((lng + 180) / 360) * WORLD,
    (WORLD / (2 * Math.PI)) * (Math.PI + Math.log(Math.tan(Math.PI / 4 + phi / 2))),
  ];
}

export function toLngLat(x: number, y: number): Point {
  const phi = 2 * Math.atan(Math.exp((y * 2 * Math.PI) / WORLD - Math.PI)) - Math.PI / 2;
  return [(x / WORLD) * 360 - 180, (phi * 180) / Math.PI];
}

/** The named roads of a network, packed to be handed to a worker. */
export interface NamedRoads {
  names: string[];
  /** Length of each name, in em. */
  widths: Float32Array;
  /** Per piece of road: which name, how important, and where its points start. */
  nameOf: Uint32Array;
  ranks: Float32Array;
  starts: Uint32Array;
  /** Longitude and latitude in turns. */
  points: Float64Array;
  /** Longitude and latitude, in turns, of the traffic lights beside the roads. */
  obstacles: Float64Array;
  /** And of the markers on junctions that stand for them further out. */
  markers: Float64Array;
}

export interface PlacedName {
  id: string;
  text: string;
  /** `[lng, lat]` of its middle. */
  position: Point;
  /** The zoom at which it starts to show. */
  minZoom: number;
  /** Its size as a share of `nameSizePx`. */
  scale: number;
  /** How far `curve` reaches to either side of the middle. */
  reach: number;
  /** The road around the middle, x and y in turns from there; see `curveAt`. */
  curve: Float32Array;
}

export interface GeoBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

// ── How names look at a zoom ───────────────────────────────────────

export const FIRST_ZOOM = 14;
const LAST_ZOOM = 19;
/** Names are added in steps of this many zoom levels. */
const ZOOM_STEP = 0.5;

/** Size of a name in pixels: a little larger with every level. */
export function nameSizePx(zoom: number): number {
  return 10.5 + 1.15 * Math.min(6, Math.max(0, zoom - FIRST_ZOOM));
}

/** By `roadRank`: the zoom from which a road is named, and how large. */
function styleOf(rank: number): { from: number; scale: number } {
  if (rank >= 4) return { from: FIRST_ZOOM, scale: 1.08 };
  if (rank >= 2.5) return { from: 14.5, scale: 1 };
  if (rank >= 1.5) return { from: 15.5, scale: 0.96 };
  return { from: rank >= 0.5 ? 16 : 17, scale: 0.92 };
}

// ── Rules, in pixels or em ─────────────────────────────────────────

/** From a name to the same one again, along the road or on another piece of it. */
const REPEAT_PX = 520;
/** Road that must be left over at both ends of a name. */
const MARGIN_EM = 0.8;
/** Between two names. */
const GAP_PX = 5;
/** Half the height of a name, with its halo. */
const HALF_HEIGHT_EM = 0.62;
/** The most a road may turn over the length of a letter or two, and over the whole name. */
const MAX_BEND = (24 * Math.PI) / 180;
const MAX_TURN = (75 * Math.PI) / 180;
/** Around an obstacle, from the zoom at which obstacles are drawn. */
const OBSTACLE_PX = 12;
const OBSTACLE_ZOOM = 15.5;
/** Main roads are named even if it gets tight until here: they are wide, and full of lights. */
const MAIN_OBSTACLE_ZOOM = 17;
/** Around a marker, and the zoom at which the last of them has given way to the lights. */
const MARKER_PX = 11;
const MARKERS_UNTIL_ZOOM = 15.75;
const MAIN_RANK = 2.5;
/** More road for a name than it needs, if there is any: seen at a slant it takes longer. */
const SPARE = [2.2, 1.8, 1.4, 1];

/** Where in its slot to look for a good place, the middle first. */
const SHIFTS = [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3, 0.42, -0.42];

/** Points of a curve. They lie closer together towards the middle, where names shrink to. */
export const CURVE_POINTS = 25;

/** One road: the pieces of one name joined end to end. */
export interface Stretch {
  x: number[];
  y: number[];
  /** Way along the road to each point. */
  along: number[];
  length: number;
  name: number;
  rank: number;
}

interface Placed {
  stretch: Stretch;
  /** Its middle, as a way along the stretch. */
  at: number;
  x: number;
  y: number;
  minZoom: number;
  scale: number;
  reach: number;
  text: string;
  /** In em. */
  width: number;
}

export class NamePlacer {
  private stretches: Stretch[];
  private placed: Placed[] = [];
  private byStretch = new Map<Stretch, Placed[]>();
  private byName = new Map<number, Placed[]>();
  private obstacles: Point[];
  private markers: Point[];
  private nextZoom = FIRST_ZOOM;

  constructor(private roads: NamedRoads) {
    this.stretches = stretchesOf(roads);
    this.obstacles = toPoints(roads.obstacles);
    this.markers = toPoints(roads.markers);
  }

  /** The names in `box` that show at `zoom` or before. */
  within({ west, south, east, north }: GeoBox, zoom: number): PlacedName[] {
    // Always in the same order, each zoom once, so the answer never depends on
    // what was asked before.
    while (this.nextZoom <= Math.min(zoom, LAST_ZOOM)) {
      this.addNames(this.nextZoom);
      this.nextZoom += ZOOM_STEP;
    }
    const [left, bottom] = toWorld(west, south);
    const [right, top] = toWorld(east, north);
    return this.placed
      .filter(
        ({ x, y, reach, minZoom }) =>
          minZoom <= zoom &&
          x + reach >= left &&
          x - reach <= right &&
          y + reach >= bottom &&
          y - reach <= top
      )
      .map(describe);
  }

  private addNames(zoom: number): void {
    const pixel = 1 / 2 ** zoom;
    const em = nameSizePx(zoom) * pixel;
    const taken = new Discs(2 * (1.08 * HALF_HEIGHT_EM * em + GAP_PX * pixel));
    for (const { stretch, at, width, scale } of this.placed) {
      const radius = HALF_HEIGHT_EM * em * scale;
      for (const [x, y] of pointsUnder(stretch, at, width * em * scale, em * scale)) {
        taken.add(x, y, radius);
      }
    }
    const lights = discsAt(this.obstacles, OBSTACLE_PX, Math.max(zoom, OBSTACLE_ZOOM));
    const mainLights = discsAt(this.obstacles, OBSTACLE_PX, Math.max(zoom, MAIN_OBSTACLE_ZOOM));
    const markers = discsAt(zoom < MARKERS_UNTIL_ZOOM ? this.markers : [], MARKER_PX, zoom);

    for (const stretch of this.stretches) {
      const { from, scale } = styleOf(stretch.rank);
      if (from > zoom) continue;
      const width = this.roads.widths[stretch.name];
      const size = em * scale;
      const need = (width + 2 * MARGIN_EM) * size;
      if (stretch.length < need) continue;

      const place = (at: number): boolean => {
        const [x, y] = pointAt(stretch, at);
        const twins = this.byName.get(stretch.name) ?? [];
        const apart = REPEAT_PX * pixel;
        // The other carriageway, a parallel service road or the arms of a
        // roundabout say the same thing.
        if (twins.some((twin) => Math.hypot(twin.x - x, twin.y - y) < apart)) return false;
        const under = pointsUnder(stretch, at, width * size, size);
        const radius = HALF_HEIGHT_EM * size;
        if (under.some(([px, py]) => taken.hits(px, py, radius + GAP_PX * pixel))) return false;
        if (under.some(([px, py]) => markers.discs.hits(px, py, radius))) return false;
        const { discs, em: nearEm } = stretch.rank >= MAIN_RANK ? mainLights : lights;
        const nearSize = nearEm * scale;
        const nearUnder = pointsUnder(stretch, at, width * nearSize, nearSize);
        if (nearUnder.some(([px, py]) => discs.hits(px, py, HALF_HEIGHT_EM * nearSize))) {
          return false;
        }
        for (const [px, py] of under) taken.add(px, py, radius);
        const name: Placed = {
          stretch,
          at,
          x,
          y,
          minZoom: zoom,
          scale,
          reach: this.reachOf(stretch, at, width * size, need / 2, size),
          text: this.roads.names[stretch.name],
          width,
        };
        this.placed.push(name);
        push(this.byName, stretch.name, name);
        push(this.byStretch, stretch, name);
        return true;
      };

      for (const [start, end] of this.gaps(stretch, need / 2, REPEAT_PX * pixel)) {
        const count = Math.max(1, Math.round((end - start) / (REPEAT_PX * pixel)));
        const slot = (end - start) / count;
        for (let i = 0; i < count; i++) {
          const middle = start + slot * (i + 0.5);
          const spots = SHIFTS.map((shift) => middle + shift * slot)
            .map((at, order) => ({ at, order, bend: bendUnder(stretch, at, width * size, size) }))
            .filter(({ bend }) => bend !== null)
            // A straighter place is worth going a little out of the middle for.
            .sort((a, b) => (a.bend ?? 0) + a.order * 0.06 - (b.bend ?? 0) - b.order * 0.06);
          spots.some(({ at }) => place(at));
        }
      }
    }
  }

  /** How far to either side the road goes on well enough to write on. */
  private reachOf(stretch: Stretch, at: number, width: number, half: number, em: number): number {
    const room = Math.min(at, stretch.length - at);
    const spare = SPARE.find(
      (share) => half * share <= room && bendUnder(stretch, at, width * share, em) !== null
    );
    return half * (spare ?? 1);
  }

  /** The parts of a road where the middle of another name may lie. */
  private gaps(stretch: Stretch, half: number, repeat: number): Point[] {
    const there = (this.byStretch.get(stretch) ?? []).map(({ at }) => at).sort((a, b) => a - b);
    const gaps: Point[] = [];
    let start = half;
    for (const at of there) {
      gaps.push([start, at - repeat]);
      start = at + repeat;
    }
    gaps.push([start, stretch.length - half]);
    return gaps.filter(([from, to]) => to >= from);
  }
}

function toPoints(lngLats: Float64Array): Point[] {
  return Array.from({ length: lngLats.length / 2 }, (_, i) =>
    toWorld(lngLats[2 * i], lngLats[2 * i + 1])
  );
}

/** Things `px` around `points` as large as they are at `zoom`, and an em there. */
function discsAt(points: Point[], px: number, zoom: number): { discs: Discs; em: number } {
  const pixel = 1 / 2 ** zoom;
  const em = nameSizePx(zoom) * pixel;
  const discs = new Discs(px * pixel + 1.08 * HALF_HEIGHT_EM * em);
  for (const [x, y] of points) discs.add(x, y, px * pixel);
  return { discs, em };
}

function describe({ stretch, at, x, y, minZoom, scale, reach, text }: Placed): PlacedName {
  const curve = new Float32Array(CURVE_POINTS * 2);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const u = (2 * i) / (CURVE_POINTS - 1) - 1;
    const [px, py] = pointAt(stretch, at + Math.sign(u) * u * u * reach);
    curve[2 * i] = px - x;
    curve[2 * i + 1] = py - y;
  }
  const position = toLngLat(x, y);
  const id = `${text}|${position[0].toFixed(6)}|${position[1].toFixed(6)}`;
  return { id, text, position, minZoom, scale, reach, curve };
}

/** The point `way` from the middle of a curve, relative to that. The shader does the same. */
export function curveAt({ curve, reach }: PlacedName, way: number): Point {
  const u = Math.sign(way) * Math.sqrt(Math.min(1, Math.abs(way) / reach));
  const f = ((u + 1) / 2) * (CURVE_POINTS - 1);
  const i = Math.min(CURVE_POINTS - 2, Math.floor(f));
  // Evenly between the two along the road, which the points are not.
  const wayTo = (index: number) => {
    const v = (2 * index) / (CURVE_POINTS - 1) - 1;
    return Math.sign(v) * v * v * reach;
  };
  const t = Math.min(1, Math.max(0, (way - wayTo(i)) / (wayTo(i + 1) - wayTo(i))));
  return [
    curve[2 * i] + (curve[2 * i + 2] - curve[2 * i]) * t,
    curve[2 * i + 1] + (curve[2 * i + 3] - curve[2 * i + 1]) * t,
  ];
}

// ── Along a road ───────────────────────────────────────────────────

export function pointAt({ x, y, along }: Stretch, way: number): Point {
  let low = 1;
  let high = along.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (along[middle] < way) low = middle + 1;
    else high = middle;
  }
  const span = along[low] - along[low - 1] || 1;
  const t = Math.min(1, Math.max(0, (way - along[low - 1]) / span));
  return [x[low - 1] + (x[low] - x[low - 1]) * t, y[low - 1] + (y[low] - y[low - 1]) * t];
}

/** Points an em apart, or a little less, under a name `width` long. */
function pointsUnder(stretch: Stretch, at: number, width: number, em: number): Point[] {
  const steps = Math.max(1, Math.ceil(width / em));
  return Array.from({ length: steps + 1 }, (_, i) =>
    pointAt(stretch, at - width / 2 + (width * i) / steps)
  );
}

/** How much the road turns under a name, radians, or null if it is too much to read. */
function bendUnder(stretch: Stretch, at: number, width: number, em: number): number | null {
  const points = pointsUnder(stretch, at, width, em);
  let turn = 0;
  let total = 0;
  let last = 0;
  for (let i = 1; i < points.length; i++) {
    const direction = Math.atan2(points[i][1] - points[i - 1][1], points[i][0] - points[i - 1][0]);
    if (i > 1) {
      const bend = angleBetween(last, direction);
      turn += bend;
      total += Math.abs(bend);
      if (Math.abs(bend) > MAX_BEND || Math.abs(turn) > MAX_TURN || total > 2 * MAX_TURN) {
        return null;
      }
    }
    last = direction;
  }
  return total;
}

/** From one direction to another, radians, the short way round. */
function angleBetween(from: number, to: number): number {
  const angle = to - from;
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

// ── Joining the pieces ─────────────────────────────────────────────

/** Pieces that meet at a sharper angle than this are not one road running on. */
const MAX_JOIN_TURN = (60 * Math.PI) / 180;

interface Piece {
  x: number[];
  y: number[];
  rank: number;
}

/** The main roads first, and the longer of two alike. */
function stretchesOf({ names, nameOf, ranks, starts, points }: NamedRoads): Stretch[] {
  const pieces: Piece[][] = names.map(() => []);
  nameOf.forEach((name, i) => {
    const x: number[] = [];
    const y: number[] = [];
    for (let p = starts[i]; p < starts[i + 1]; p++) {
      const [px, py] = toWorld(points[2 * p], points[2 * p + 1]);
      x.push(px);
      y.push(py);
    }
    pieces[name].push({ x, y, rank: ranks[i] });
  });
  return pieces
    .flatMap((same, name) => joinPieces(same, name))
    .sort((a, b) => b.rank - a.rank || b.length - a.length || a.x[0] - b.x[0]);
}

/** Joins pieces of one name that share an end point and run on from each other. */
export function joinPieces(pieces: Piece[], name = 0): Stretch[] {
  const key = (x: number, y: number) => `${x},${y}`;
  const ending = new Map<string, number[]>();
  pieces.forEach(({ x, y }, i) => {
    push(ending, key(x[0], y[0]), i);
    push(ending, key(x[x.length - 1], y[y.length - 1]), i);
  });

  const used = new Set<number>();
  /** Extends the line past its last point for as long as an unused piece runs on there. */
  const extend = (x: number[], y: number[]) => {
    for (;;) {
      const end = x.length - 1;
      const heading = Math.atan2(y[end] - y[end - 1], x[end] - x[end - 1]);
      let best: { piece: number; x: number[]; y: number[] } | null = null;
      let least = MAX_JOIN_TURN;
      for (const i of ending.get(key(x[end], y[end])) ?? []) {
        if (used.has(i)) continue;
        const forward = pieces[i].x[0] === x[end] && pieces[i].y[0] === y[end];
        const nx = forward ? pieces[i].x : [...pieces[i].x].reverse();
        const ny = forward ? pieces[i].y : [...pieces[i].y].reverse();
        const turn = Math.abs(angleBetween(heading, Math.atan2(ny[1] - ny[0], nx[1] - nx[0])));
        if (turn > least) continue;
        least = turn;
        best = { piece: i, x: nx, y: ny };
      }
      if (!best) return;
      used.add(best.piece);
      for (let p = 1; p < best.x.length; p++) {
        x.push(best.x[p]);
        y.push(best.y[p]);
      }
    }
  };

  const joined: Stretch[] = [];
  pieces.forEach((piece, i) => {
    if (used.has(i)) return;
    used.add(i);
    const x = [...piece.x];
    const y = [...piece.y];
    extend(x, y);
    x.reverse();
    y.reverse();
    extend(x, y);
    const along = [0];
    for (let p = 1; p < x.length; p++) {
      along.push(along[p - 1] + Math.hypot(x[p] - x[p - 1], y[p] - y[p - 1]));
    }
    joined.push({ x, y, along, length: along[along.length - 1], name, rank: piece.rank });
  });
  return joined;
}

function push<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

/** Discs on the map, to ask whether another one touches any of them. */
class Discs {
  private cells = new Map<number, number[]>();

  /** `cell`: at least the two radii of any two discs that are compared. */
  constructor(private cell: number) {}

  add(x: number, y: number, radius: number): void {
    const key = Discs.key(Math.floor(x / this.cell), Math.floor(y / this.cell));
    const list = this.cells.get(key);
    if (list) list.push(x, y, radius);
    else this.cells.set(key, [x, y, radius]);
  }

  hits(x: number, y: number, radius: number): boolean {
    const cx = Math.floor(x / this.cell);
    const cy = Math.floor(y / this.cell);
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        const discs = this.cells.get(Discs.key(ix, iy));
        if (!discs) continue;
        for (let i = 0; i < discs.length; i += 3) {
          if (Math.hypot(discs[i] - x, discs[i + 1] - y) < discs[i + 2] + radius) return true;
        }
      }
    }
    return false;
  }

  private static key(ix: number, iy: number): number {
    return ix * 2 ** 26 + iy;
  }
}
