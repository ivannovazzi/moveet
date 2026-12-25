import type { Vehicle, VehicleDTO, Edge, VehicleType } from "../types";
import { VEHICLE_CONSTANTS } from "../constants";
import type { RoadNetwork } from "./RoadNetwork";
import { config } from "../utils/config";
import { CircularBuffer } from "../utils/CircularBuffer";
import { serializeVehicle } from "../utils/serializer";
import type { FleetManager } from "./FleetManager";
import { distributeByWeight } from "../utils/vehicleProfiles";
import type { Rng } from "../utils/rng";
import type { EtaProvider, StandingProvider } from "./GameLoop";
import { KerbPlaces, type KerbPlace } from "./traffic/KerbPlaces";
import { interpolatePosition } from "../utils/helpers";

/**
 * Manages vehicle state: add/remove/get/update vehicles, visited edges, and edge spatial index.
 */
export class VehicleRegistry {
  private vehicles: Map<string, Vehicle> = new Map();
  private visitedEdges: Map<string, CircularBuffer<string>> = new Map();

  // Edge -> vehicle spatial index for O(1) lookups
  private vehiclesByEdge: Map<string, Set<string>> = new Map();

  /**
   * Optional live-ETA source, so a polled `GET /vehicles` reports the same
   * `etaSeconds` the WebSocket feed is streaming. See {@link EtaProvider}.
   */
  public etaProvider: EtaProvider | null = null;
  /** The same for `standing`. */
  public standingReason: StandingProvider | null = null;

  /** Where at the kerb vehicles enter the map. */
  private readonly kerb: KerbPlaces;
  private isKerbOutdated = false;

  constructor(
    private network: RoadNetwork,
    private fleetManager: FleetManager,
    private readonly options: {
      /** Synthetic fleet size, read when the roster is loaded. Default: VEHICLE_COUNT. */
      vehicleCount?: () => number;
      /** Source of random start edges. Default: the ambient one. */
      random?: Rng;
    } = {}
  ) {
    this.kerb = new KerbPlaces(network);
  }

  // ─── Vehicle CRUD ──────────────────────────────────────────────────

  /**
   * Creates a new vehicle with default or random edge start.
   * When seedPosition is provided, finds the nearest node and uses one of
   * its connected edges as the starting edge instead of a random one. The
   * vehicle stands at the kerb, at the first free place from there on.
   *
   * @param onVehicleAdded - callback invoked after vehicle is placed (e.g. to set a route)
   * @param metadata - arbitrary source-provided metadata, stored opaquely on the vehicle
   * @param heading - with a seed position, prefer the road leaving the node closest to this bearing
   */
  addVehicle(
    id: string,
    name: string,
    seedPosition?: [number, number],
    vehicleType: VehicleType = "car",
    onVehicleAdded?: (vehicleId: string) => void,
    metadata?: Record<string, unknown>,
    heading?: number
  ): void {
    const { edge: startEdge, progress } = this.takeKerbPlace(
      id,
      this.pickStartEdge(seedPosition, heading),
      vehicleType,
      heading
    );

    this.vehicles.set(id, {
      id,
      name,
      type: vehicleType,
      currentEdge: startEdge,
      position: positionOn(startEdge, progress),
      // It has not set off yet.
      speed: 0,
      bearing: startEdge.bearing,
      progress,
      ...(metadata !== undefined ? { sourceMetadata: metadata } : {}),
    });

    this.addToEdgeIndex(id, startEdge.id);
    const buffer = new CircularBuffer<string>(VEHICLE_CONSTANTS.MAX_VISITED_EDGES);
    buffer.add(startEdge.id);
    this.visitedEdges.set(id, buffer);

    onVehicleAdded?.(id);
  }

  /**
   * The edge a vehicle starts on. With a position, the vehicle is snapped to
   * the nearest road node and takes one of the roads leaving it: the one whose
   * bearing is closest to `heading` when given, else the first the
   * vehicle can come back from. Without a position (or at an isolated node) it
   * is a random edge.
   */
  pickStartEdge(position?: [number, number], heading?: number): Edge {
    if (!position) return this.network.getRandomEdge(this.options.random);
    const node = this.network.findNearestNode(position);
    if (node.connections.length === 0) return this.network.getRandomEdge(this.options.random);
    if (heading === undefined) return this.network.getRoadsToStartOn(node)[0];
    let best = node.connections[0];
    let bestDiff = Infinity;
    for (const edge of node.connections) {
      const raw = Math.abs((((edge.bearing - heading) % 360) + 360) % 360);
      const diff = Math.min(raw, 360 - raw);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = edge;
      }
    }
    return best;
  }

  /**
   * Vehicles have moved, so what stands at the kerb has to be looked up again
   * before the next one is placed. Not before: many may be placed at once, and
   * the way outward from their start is searched only once for all of them.
   */
  vehiclesMoved(): void {
    this.isKerbOutdated = true;
  }

  private takeKerbPlace(id: string, from: Edge, type: VehicleType, heading?: number): KerbPlace {
    if (this.isKerbOutdated) {
      this.kerb.reset([...this.vehicles.values()].filter(({ speed }) => speed === 0));
      this.isKerbOutdated = false;
    }
    return this.kerb.take(id, from, type, heading);
  }

  /**
   * Moves an existing vehicle to the first free place at the kerb from the start
   * of `from` on, resetting its edge history. Returns the edge it left, for the
   * caller's traffic bookkeeping. Route state is the caller's to clear.
   */
  relocate(vehicleId: string, from: Edge, heading?: number): Edge | undefined {
    const vehicle = this.vehicles.get(vehicleId);
    if (!vehicle) return undefined;
    const previous = vehicle.currentEdge;
    const { edge, progress } = this.takeKerbPlace(vehicleId, from, vehicle.type, heading);
    this.moveInEdgeIndex(vehicleId, previous.id, edge.id);
    vehicle.currentEdge = edge;
    vehicle.position = positionOn(edge, progress);
    vehicle.bearing = edge.bearing;
    vehicle.progress = progress;
    vehicle.speed = 0;
    vehicle.dwellUntil = undefined;
    const buffer = new CircularBuffer<string>(VEHICLE_CONSTANTS.MAX_VISITED_EDGES);
    buffer.add(edge.id);
    this.visitedEdges.set(vehicleId, buffer);
    return previous;
  }

  /**
   * Loads vehicles from config or type distribution.
   *
   * @param placementFor - optional start position (and heading) per vehicle;
   *   undefined means the usual random spawn
   */
  loadFromData(
    vehicleTypes?: Partial<Record<VehicleType, number>>,
    onVehicleAdded?: (vehicleId: string) => void,
    placementFor?: (
      vehicleId: string,
      type: VehicleType
    ) => { position: [number, number]; heading?: number } | undefined
  ): void {
    // When no explicit types provided, use weighted distribution across all types
    const types =
      vehicleTypes && Object.keys(vehicleTypes).length > 0
        ? vehicleTypes
        : distributeByWeight(this.options.vehicleCount?.() ?? config.vehicleCount);

    let idx = 0;
    const typeCounters: Partial<Record<VehicleType, number>> = {};

    for (const [type, count] of Object.entries(types)) {
      for (let i = 0; i < (count as number); i++) {
        const vType = type as VehicleType;
        typeCounters[vType] = (typeCounters[vType] ?? 0) + 1;
        const label = type.charAt(0).toUpperCase() + type.slice(1);
        const id = idx.toString();
        const placement = placementFor?.(id, vType);
        this.addVehicle(
          id,
          `${label}-${typeCounters[vType]}`,
          placement?.position,
          vType,
          onVehicleAdded,
          undefined,
          placement?.heading
        );
        idx++;
      }
    }
  }

  get(vehicleId: string): Vehicle | undefined {
    return this.vehicles.get(vehicleId);
  }

  has(vehicleId: string): boolean {
    return this.vehicles.has(vehicleId);
  }

  getAll(): Map<string, Vehicle> {
    return this.vehicles;
  }

  getAllSerialized(): VehicleDTO[] {
    return Array.from(this.vehicles.values()).map((v) =>
      serializeVehicle(
        v,
        this.fleetManager.getVehicleFleetId(v.id),
        this.etaProvider?.(v),
        undefined,
        this.standingReason?.(v)
      )
    );
  }

  // ─── Visited edges ────────────────────────────────────────────────

  getVisitedEdges(vehicleId: string): CircularBuffer<string> | undefined {
    return this.visitedEdges.get(vehicleId);
  }

  // ─── Edge spatial index management ────────────────────────────────

  addToEdgeIndex(vehicleId: string, edgeId: string): void {
    let vehiclesOnEdge = this.vehiclesByEdge.get(edgeId);
    if (!vehiclesOnEdge) {
      vehiclesOnEdge = new Set();
      this.vehiclesByEdge.set(edgeId, vehiclesOnEdge);
    }
    vehiclesOnEdge.add(vehicleId);
  }

  removeFromEdgeIndex(vehicleId: string, edgeId: string): void {
    const vehiclesOnEdge = this.vehiclesByEdge.get(edgeId);
    if (vehiclesOnEdge) {
      vehiclesOnEdge.delete(vehicleId);
      if (vehiclesOnEdge.size === 0) {
        this.vehiclesByEdge.delete(edgeId);
      }
    }
  }

  moveInEdgeIndex(vehicleId: string, fromEdgeId: string, toEdgeId: string): void {
    this.removeFromEdgeIndex(vehicleId, fromEdgeId);
    this.addToEdgeIndex(vehicleId, toEdgeId);
  }

  getVehiclesByEdge(): Map<string, Set<string>> {
    return this.vehiclesByEdge;
  }

  getVehiclesOnEdge(edgeId: string): Set<string> | undefined {
    return this.vehiclesByEdge.get(edgeId);
  }

  /**
   * Finds the nearest vehicle ahead on the same edge.
   * Uses the edge spatial index for O(1) lookup of candidates.
   */
  findVehicleAhead(vehicle: Vehicle): Vehicle | undefined {
    const edgeId = vehicle.currentEdge.id;
    const vehicleIdsOnEdge = this.vehiclesByEdge.get(edgeId);
    if (!vehicleIdsOnEdge) return undefined;

    let closestAhead: Vehicle | undefined;
    let closestProgress = Infinity;

    for (const id of vehicleIdsOnEdge) {
      if (id === vehicle.id) continue;
      const other = this.vehicles.get(id);
      if (!other) continue;
      if (other.progress > vehicle.progress && other.progress < closestProgress) {
        closestProgress = other.progress;
        closestAhead = other;
      }
    }

    return closestAhead;
  }

  // ─── Reset ────────────────────────────────────────────────────────

  /**
   * Clears all vehicle state for a reset. Caller should re-add vehicles after.
   */
  reset(): void {
    this.vehicles = new Map();
    this.visitedEdges = new Map();
    this.vehiclesByEdge = new Map();
    this.kerb.reset();
    this.isKerbOutdated = false;
  }
}

function positionOn({ start, end }: Edge, progress: number): [number, number] {
  return interpolatePosition(start.coordinates, end.coordinates, progress);
}
