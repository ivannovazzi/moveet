/**
 * Spatial indexing for the road network: a uniform grid for O(1)-ish
 * nearest-node lookups, a coarse sector grid for geographically uniform
 * random spawn/destination selection, and POI-node bucketing.
 *
 * Extracted from RoadNetwork (architecture review #6). It holds references to
 * the graph's `nodes` and `edges` Maps (NOT copies) so that the facade and the
 * index see the same node set; this preserves the existing behaviour where
 * clearing the network's node Map makes nearest-node queries fail.
 */

import type { Node, Edge, POI, BoundingBox } from "../../types";
import * as utils from "../../utils/helpers";
import { SPATIAL_GRID } from "../../constants";
import { getAmbientRng, type Rng } from "../../utils/rng";
import { config } from "../../utils/config";
import { runSliced, runToEnd, SLICE_MASK } from "../../utils/sliced";
import { findFragmentNodes } from "./mainComponent";

const SECTORS_N = config.sectorsN;

/** Edges longer than this (km) are looked through one by one instead of by their start node. */
const LONG_EDGE_KM = 0.25;

/** The point of a road closest to somewhere. */
export interface NearestEdge {
  edge: Edge;
  /** `[lat, lon]` on the edge. */
  position: [number, number];
  /** How far away that is. */
  km: number;
}

export class SpatialIndex {
  private readonly nodes: Map<string, Node>;
  private readonly edges: Map<string, Edge>;
  private readonly pois: POI[];

  private gridCellSize = SPATIAL_GRID.CELL_SIZE;
  private spatialGrid: Map<string, Node[]> = new Map();

  private bbox = {
    minLat: Infinity,
    maxLat: -Infinity,
    minLon: Infinity,
    maxLon: -Infinity,
  };

  /** Nodes cut off from the main part of the map (see `mainComponent.ts`). */
  private fragments: ReadonlySet<Node> = new Set();

  private sectorEdges: Edge[][] = [];
  private sectorNodes: Node[][] = [];
  private longEdges: Edge[] = [];

  // POI nodes + their sector buckets, memoized on first use.
  private poiNodes: Node[] | null = null;
  private poiSectorBuckets: Node[][] | null = null;

  /** `deferBuild` leaves the index empty for {@link SpatialIndex.buildSliced} to fill. */
  constructor(nodes: Map<string, Node>, edges: Map<string, Edge>, pois: POI[], deferBuild = false) {
    this.nodes = nodes;
    this.edges = edges;
    this.pois = pois;
    if (!deferBuild) runToEnd(this.buildSteps());
  }

  /**
   * Builds the index with the event loop kept responsive: the same steps as
   * the constructor, run in time slices (see {@link runSliced}). Used when a
   * map is loaded while the server is live.
   */
  static async buildSliced(
    nodes: Map<string, Node>,
    edges: Map<string, Edge>,
    pois: POI[]
  ): Promise<SpatialIndex> {
    const index = new SpatialIndex(nodes, edges, pois, true);
    await runSliced(index.buildSteps());
    // The POI -> nearest-node table is otherwise computed on first use, which
    // is the respawn right after a map switch: about a second on a city with
    // tens of thousands of POIs. Done here, it costs no event-loop stall.
    await runSliced(index.poiNodeSteps());
    return index;
  }

  /** Fills {@link getPOINodes}' memo, yielding every few hundred lookups. */
  private *poiNodeSteps(): Generator<void, void> {
    const poiNodes: Node[] = [];
    for (let i = 0; i < this.pois.length; i++) {
      poiNodes.push(this.findNearestNode(this.pois[i].coordinates));
      if ((i & 255) === 255) yield;
    }
    this.poiNodes ??= poiNodes;
  }

  /** Bbox, nearest-node grid, main part and sector buckets; yields every few thousand items. */
  private *buildSteps(): Generator<void, void> {
    yield* this.computeBbox();
    yield* this.buildSpatialIndex();
    this.fragments = yield* findFragmentNodes(this.nodes);
    yield* this.buildSectorIndex();
  }

  private *computeBbox(): Generator<void, void> {
    let i = 0;
    for (const node of this.nodes.values()) {
      const [lat, lon] = node.coordinates;
      if (lat < this.bbox.minLat) this.bbox.minLat = lat;
      if (lat > this.bbox.maxLat) this.bbox.maxLat = lat;
      if (lon < this.bbox.minLon) this.bbox.minLon = lon;
      if (lon > this.bbox.maxLon) this.bbox.maxLon = lon;
      if ((++i & SLICE_MASK) === 0) yield;
    }
  }

  private gridKey(lat: number, lon: number): string {
    const gx = Math.floor(lat / this.gridCellSize);
    const gy = Math.floor(lon / this.gridCellSize);
    return `${gx},${gy}`;
  }

  private *buildSpatialIndex(): Generator<void, void> {
    let i = 0;
    for (const node of this.nodes.values()) {
      const key = this.gridKey(node.coordinates[0], node.coordinates[1]);
      let cell = this.spatialGrid.get(key);
      if (!cell) {
        cell = [];
        this.spatialGrid.set(key, cell);
      }
      cell.push(node);
      if ((++i & SLICE_MASK) === 0) yield;
    }
  }

  private *buildSectorIndex(): Generator<void, void> {
    // Divide the bbox into a SECTORS_N × SECTORS_N coarse grid.
    // Assign edges AND nodes to sectors by position.
    // Each occupied sector gets equal weight regardless of road density,
    // so both spawning and destination selection are geographically uniform.
    // Only the main part of the map is offered: a vehicle spawned in or sent to
    // a fragment could have no route from then on.
    const { minLat, maxLat, minLon, maxLon } = this.bbox;
    const latStep = (maxLat - minLat) / SECTORS_N;
    const lonStep = (maxLon - minLon) / SECTORS_N;

    const edgeSectorMap = new Map<number, Edge[]>();
    const nodeSectorMap = new Map<number, Node[]>();

    let i = 0;
    for (const edge of this.edges.values()) {
      if ((++i & SLICE_MASK) === 0) yield;
      if (edge.distance > LONG_EDGE_KM) this.longEdges.push(edge);
      if (edge.start.connections.length === 0) continue;
      if (this.fragments.has(edge.start) || this.fragments.has(edge.end)) continue;
      const [lat, lon] = edge.start.coordinates;
      const row = Math.min(Math.floor((lat - minLat) / latStep), SECTORS_N - 1);
      const col = Math.min(Math.floor((lon - minLon) / lonStep), SECTORS_N - 1);
      const key = row * SECTORS_N + col;
      let bucket = edgeSectorMap.get(key);
      if (!bucket) {
        bucket = [];
        edgeSectorMap.set(key, bucket);
      }
      bucket.push(edge);
    }

    for (const node of this.nodes.values()) {
      if ((++i & SLICE_MASK) === 0) yield;
      if (this.fragments.has(node)) continue;
      const [lat, lon] = node.coordinates;
      const row = Math.min(Math.floor((lat - minLat) / latStep), SECTORS_N - 1);
      const col = Math.min(Math.floor((lon - minLon) / lonStep), SECTORS_N - 1);
      const key = row * SECTORS_N + col;
      let bucket = nodeSectorMap.get(key);
      if (!bucket) {
        bucket = [];
        nodeSectorMap.set(key, bucket);
      }
      bucket.push(node);
    }

    this.sectorEdges = Array.from(edgeSectorMap.values());
    this.sectorNodes = Array.from(nodeSectorMap.values());
  }

  public getBoundingBox(): BoundingBox {
    return { ...this.bbox };
  }

  /** Whether the node is in the main part of the map, where every node reaches every other. */
  public isInMainPart(node: Node): boolean {
    return !this.fragments.has(node);
  }

  /** Of the nodes in the main part of the map within `maxKm` of `from`, the nearest to `position`. */
  public findMainNodeNear(from: Node, position: [number, number], maxKm: number): Node | null {
    const [lat, lon] = from.coordinates;
    // Generous (a degree of latitude is 111 km), as every node is measured anyway.
    const latSpan = maxKm / 110;
    const lonSpan = latSpan / Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
    const cell = (degrees: number) => Math.floor(degrees / this.gridCellSize);

    let nearest: Node | null = null;
    let minDistance = Infinity;
    for (let gx = cell(lat - latSpan); gx <= cell(lat + latSpan); gx++) {
      for (let gy = cell(lon - lonSpan); gy <= cell(lon + lonSpan); gy++) {
        for (const node of this.spatialGrid.get(`${gx},${gy}`) ?? []) {
          if (this.fragments.has(node)) continue;
          if (utils.calculateDistance(from.coordinates, node.coordinates) > maxKm) continue;
          const distance = utils.calculateDistance(position, node.coordinates);
          if (distance < minDistance) {
            minDistance = distance;
            nearest = node;
          }
        }
      }
    }
    return nearest;
  }

  /**
   * Those of `edges` that end in the main part of the map; all of them when
   * that leaves none, or when the map has no fragments.
   */
  public preferMainPart(edges: Edge[]): Edge[] {
    if (this.fragments.size === 0 || !edges.some((edge) => this.fragments.has(edge.end))) {
      return edges;
    }
    const main = edges.filter((edge) => !this.fragments.has(edge.end));
    return main.length > 0 ? main : edges;
  }

  public getRandomEdge(rng: Rng = getAmbientRng()): Edge {
    // Geographic sector normalization: pick a random occupied sector
    // (10×10 coarse grid over the bbox), then pick a random edge within it.
    const bucket = this.sectorEdges[Math.floor(rng.next() * this.sectorEdges.length)];
    return bucket[Math.floor(rng.next() * bucket.length)];
  }

  public getRandomNode(rng: Rng = getAmbientRng()): Node {
    // Sector-based: pick a random occupied sector, then a random node within it.
    const bucket = this.sectorNodes[Math.floor(rng.next() * this.sectorNodes.length)];
    return bucket[Math.floor(rng.next() * bucket.length)];
  }

  public getRandomPOINode(rng: Rng = getAmbientRng()): Node | null {
    const buckets = this.getPOISectorBuckets();
    if (buckets.length === 0) return null;
    const bucket = buckets[Math.floor(rng.next() * buckets.length)];
    return bucket[Math.floor(rng.next() * bucket.length)];
  }

  /**
   * POI nodes (nearest graph node to each POI), memoized on first use. The POI
   * set and graph are fixed after build, so this is computed once.
   */
  public getPOINodes(): Node[] {
    if (this.poiNodes) return this.poiNodes;
    this.poiNodes = this.pois.map((poi) => this.findNearestNode(poi.coordinates));
    return this.poiNodes;
  }

  /**
   * POI nodes in the main part of the map, bucketed by geographic sector,
   * computed once and memoized.
   */
  private getPOISectorBuckets(): Node[][] {
    if (this.poiSectorBuckets) return this.poiSectorBuckets;

    const poiNodes = this.getPOINodes();
    const { minLat, maxLat, minLon, maxLon } = this.bbox;
    const latStep = (maxLat - minLat) / SECTORS_N;
    const lonStep = (maxLon - minLon) / SECTORS_N;
    const poiSectors = new Map<number, Node[]>();
    for (const node of poiNodes) {
      if (this.fragments.has(node)) continue;
      const [lat, lon] = node.coordinates;
      const row = Math.min(Math.floor((lat - minLat) / latStep), SECTORS_N - 1);
      const col = Math.min(Math.floor((lon - minLon) / lonStep), SECTORS_N - 1);
      const key = row * SECTORS_N + col;
      let bucket = poiSectors.get(key);
      if (!bucket) {
        bucket = [];
        poiSectors.set(key, bucket);
      }
      bucket.push(node);
    }
    this.poiSectorBuckets = Array.from(poiSectors.values());
    return this.poiSectorBuckets;
  }

  /**
   * The road segment closest to `position`, or null when none is within `maxKm`.
   *
   * Measured to the segment itself: the nearest node can belong to another road
   * when the one meant is straight, and so has no node close by.
   */
  public findNearestEdge(position: [number, number], maxKm: number): NearestEdge | null {
    let nearest: Edge | null = null;
    let along = 0;
    let km = maxKm;
    const measure = (edge: Edge) => {
      const found = utils.projectOntoSegment(
        position,
        edge.start.coordinates,
        edge.end.coordinates
      );
      if (nearest ? found.km >= km : found.km > km) return;
      nearest = edge;
      along = found.t;
      km = found.km;
    };

    // An edge within reach starts at most its own length further away.
    const [lat, lon] = position;
    const latSpan = (maxKm + LONG_EDGE_KM) / 110;
    const lonSpan = latSpan / Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
    const cell = (degrees: number) => Math.floor(degrees / this.gridCellSize);
    for (let gx = cell(lat - latSpan); gx <= cell(lat + latSpan); gx++) {
      for (let gy = cell(lon - lonSpan); gy <= cell(lon + lonSpan); gy++) {
        for (const node of this.spatialGrid.get(`${gx},${gy}`) ?? []) {
          node.connections.forEach(measure);
        }
      }
    }
    this.longEdges.forEach(measure);

    // Assigned in the closure above, which the compiler does not follow.
    const edge = nearest as Edge | null;
    if (!edge) return null;
    const { start, end } = edge;
    return {
      edge,
      position: utils.interpolatePosition(start.coordinates, end.coordinates, along),
      km,
    };
  }

  /**
   * Finds the nearest road network node to a given geographic position.
   * Uses an expanding grid-ring search, falling back to a linear scan.
   *
   * @param position - Geographic coordinates as [latitude, longitude]
   * @returns The nearest Node in the network
   * @throws {Error} If network has no nodes
   */
  public findNearestNode(position: [number, number]): Node {
    const [lat, lon] = position;
    const gx = Math.floor(lat / this.gridCellSize);
    const gy = Math.floor(lon / this.gridCellSize);

    let nearest: Node | null = null;
    let minDistance = Infinity;

    // Search expanding rings of grid cells
    for (let radius = 0; radius <= 3; radius++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          if (radius > 0 && Math.abs(dx) < radius && Math.abs(dy) < radius) continue;
          const key = `${gx + dx},${gy + dy}`;
          const cell = this.spatialGrid.get(key);
          if (!cell) continue;
          for (const node of cell) {
            const distance = utils.calculateDistance(position, node.coordinates);
            if (distance < minDistance) {
              minDistance = distance;
              nearest = node;
            }
          }
        }
      }
      if (nearest) return nearest;
    }

    // Fallback to linear scan if grid search fails
    for (const node of this.nodes.values()) {
      const distance = utils.calculateDistance(position, node.coordinates);
      if (distance < minDistance) {
        minDistance = distance;
        nearest = node;
      }
    }
    if (!nearest) throw new Error("Network has no nodes");
    return nearest;
  }
}
