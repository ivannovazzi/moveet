import type {
  Vehicle,
  Incident,
  VehicleDTO,
  Direction,
  DirectionResult,
  StartOptions,
  Waypoint,
  TrafficProfile,
  VehicleType,
  VehicleEtaUpdate,
  SignalsDTO,
  TrafficModel,
  TrafficStatsDTO,
} from "../types";
import { SimulationClock } from "./SimulationClock";
import type { RoadNetwork } from "./RoadNetwork";
import { config as processConfig, type AppConfig } from "../utils/config";
import { EventEmitter } from "events";
import { serializeVehicle } from "../utils/serializer";
import { TrafficManager } from "./TrafficManager";
import { LanePositions } from "./traffic/LanePositions";
import { RoadState } from "./traffic/RoadState";
import { TrafficFlow, type TrafficTally } from "./traffic/TrafficFlow";
import { FleetManager } from "./FleetManager";
import {
  VEHICLE_PROFILES,
  distributeByWeight,
  getProfile,
  pickRandomType,
} from "../utils/vehicleProfiles";
import { VehicleRegistry } from "./VehicleRegistry";
import { RouteManager, heatZoneSpeedFactorFor } from "./RouteManager";
import { GameLoop } from "./GameLoop";
import type { VehicleStep } from "./ws/vehicleStep";
import { splitIntoSteps, type SimulationEngine } from "./SimulationEngine";
import { AdapterSyncManager } from "./AdapterSyncManager";
import { AnalyticsAccumulator } from "./AnalyticsAccumulator";
import { DeviceFaultManager, parseFaultProfilesEnv } from "./faults";
import {
  ConditionManager,
  OutsideNetworkError,
  StartPointManager,
  outsideNetwork,
  parseConditionsEnv,
  parseStartPointsEnv,
  type Placement,
} from "./conditions";
import logger from "../utils/logger";
import { SimulationRandom } from "../utils/simulationRandom";
import type { Timers } from "../utils/timers";
import type { StandingReason, TrafficSnapshot } from "@moveet/shared-types";

/** What one simulation is built from. Everything defaults to the live server's setup. */
export interface VehicleManagerOptions {
  /** Settings to run on. Default: the process configuration. */
  config?: AppConfig;
  /** Every random choice of the run. Default: unseeded. */
  random?: SimulationRandom;
  /** Simulated time. Default: 07:00 today at 1x, timestamps starting from now. */
  clock?: SimulationClock;
  /** Timestamp a faulted device puts on a fix reported at simulated time `now`. Default: real time. */
  stampTime?: (now: number) => number;
  /** Told how many vehicles are waiting for a route. Default: the Prometheus gauge. */
  onUnroutedCount?: (count: number) => void;
}

/**
 * Thin facade/coordinator that delegates to focused sub-managers:
 * - VehicleRegistry: vehicle state (add/remove/get/update vehicles, edge spatial index)
 * - RouteManager: route/waypoint tracking, pathfinding, movement physics
 * - GameLoop: tick/timing logic
 * - AdapterSyncManager: adapter integration
 * - DeviceFaultManager: per-vehicle device fault injection at telemetry egress
 * - ConditionManager: composable, time-bounded conditions (fault layers, parking)
 * - StartPointManager: where vehicles enter the map
 *
 * Maintains the same public API as the original monolithic class for backward compatibility.
 */
export class VehicleManager extends EventEmitter {
  // ─── Sub-managers ─────────────────────────────────────────────────
  public readonly registry: VehicleRegistry;
  public readonly routeManager: RouteManager;
  public readonly gameLoop: GameLoop;
  public readonly adapterSync: AdapterSyncManager;
  public readonly analytics: AnalyticsAccumulator;
  public readonly faults: DeviceFaultManager;
  public readonly conditions: ConditionManager;
  public readonly startPoints: StartPointManager;

  public readonly clock: SimulationClock;
  /** The source of every random choice in this simulation. */
  public readonly random: SimulationRandom;
  private readonly config: AppConfig;
  private readonly traffic: TrafficManager;
  /** The realistic traffic model; idle while `trafficModel` is `simple`. */
  public readonly trafficFlow: TrafficFlow;
  /** Where on the road each vehicle is, for the map. */
  private readonly lanes: LanePositions;
  /** How every road runs, for the map. Idle until somebody watches. */
  public readonly roadState: RoadState;
  public readonly fleets = new FleetManager();

  private pendingVehicleTypes?: Partial<Record<VehicleType, number>>;

  private options: StartOptions;

  /** Told of every junction a vehicle drives over, in the middle of a step. */
  public onNodePassed?: (vehicleId: string, position: [number, number]) => void;

  constructor(
    private network: RoadNetwork,
    private readonly fleetManager: FleetManager,
    options: VehicleManagerOptions = {}
  ) {
    super();
    const config = options.config ?? processConfig;
    this.config = config;
    this.random = options.random ?? new SimulationRandom();
    this.clock =
      options.clock ??
      new SimulationClock({ startHour: 7, speedMultiplier: 1, timelineStart: Date.now() });
    this.traffic = new TrafficManager(this.clock);
    this.options = {
      updateInterval: config.updateInterval,
      // 0 means "follow updateInterval"; resolve to a concrete value up front so
      // the option is always a usable number.
      adapterSyncInterval: config.adapterSyncInterval || config.updateInterval,
      minSpeed: config.minSpeed,
      maxSpeed: config.maxSpeed,
      speedVariation: config.speedVariation,
      acceleration: config.acceleration,
      deceleration: config.deceleration,
      turnThreshold: config.turnThreshold,
      heatZoneSpeedFactor: config.heatZoneSpeedFactor,
      trafficModel: config.trafficModel,
    };

    // Initialize sub-managers
    this.registry = new VehicleRegistry(network, fleetManager, {
      vehicleCount: () => config.vehicleCount,
      random: this.random.stream("placement"),
    });
    this.routeManager = new RouteManager(network, this.registry, this.traffic, {
      random: this.random.stream("movement"),
      now: () => this.clock.timeline(),
      pathfindCooldownMs: config.pathfindCooldownMs,
      onUnroutedCount: options.onUnroutedCount,
      idleVehicles: config.idleVehicles,
    });
    this.trafficFlow = new TrafficFlow(
      {
        network,
        random: this.random.stream("signals"),
        now: () => this.clock.timeline(),
        vehicle: (id) => this.registry.get(id),
        wander: (vehicle, from) => this.routeManager.getNextEdge(vehicle, from),
      },
      config.trafficModel === "realistic"
    );
    this.routeManager.setTrafficFlow(this.trafficFlow);
    this.gameLoop = new GameLoop(
      this.registry,
      (vehicle, deltaMs) => this.updateVehicle(vehicle, deltaMs),
      fleetManager,
      this.clock,
      config.updateInterval
    );
    this.lanes = new LanePositions({
      driveSide: () => network.driveSide,
      laneOf: (vehicle) => {
        if (this.trafficFlow.enabled) return this.trafficFlow.laneOf(vehicle);
        return vehicle.dwellUntil === undefined ? 0 : null;
      },
      edgeAhead: (vehicle, k) =>
        this.routeManager.hasRoute(vehicle.id)
          ? this.routeManager.edgeAhead(vehicle, k)
          : this.trafficFlow.wanderEdge(vehicle, k),
      hasDestination: (vehicle) => this.routeManager.hasRoute(vehicle.id),
    });
    this.gameLoop.lanes = this.lanes;
    this.gameLoop.overdue = () => this.routeManager.searchesOverdue();
    this.engine.addSystem(this.trafficFlow);
    this.roadState = new RoadState({
      network,
      vehicles: () => this.registry.getAll().values(),
      isTelling: (vehicle) =>
        this.trafficFlow.enabled
          ? this.trafficFlow.isDriving(vehicle) && this.trafficFlow.showsTraffic(vehicle)
          : vehicle.dwellUntil === undefined && vehicle.speed > 0,
      queueOf: (vehicle) => (this.trafficFlow.enabled ? this.trafficFlow.queueOf(vehicle) : 0),
      // The simple model has no traffic besides the simulated vehicles.
      background: (highway) =>
        this.trafficFlow.enabled ? this.traffic.getBackgroundFactor(highway) : 1,
      heatZoneFactor: (position) =>
        network.isPositionInHeatZone(position)
          ? heatZoneSpeedFactorFor(
              this.options.heatZoneSpeedFactor,
              network.getHeatZoneIntensityAt(position)
            )
          : 1,
    });
    this.engine.addSystem(this.roadState);
    this.adapterSync = new AdapterSyncManager(config);
    this.analytics = new AnalyticsAccumulator(
      this.registry,
      fleetManager,
      (vehicle) => vehicle.speed > 0 || this.trafficFlow.isDriving(vehicle),
      () => this.clock.timeline()
    );
    this.network.setHeatZoneClock(() => this.clock.timeline());
    // Throws on a malformed FAULT_PROFILES, aborting startup: a fault layer
    // that armed nothing because of a typo is worse than a boot failure.
    this.faults = new DeviceFaultManager({
      enabled: config.faultsEnabled,
      seed: config.faultSeed ?? this.random.seed,
      stampTime: options.stampTime ?? (() => Date.now()),
      ...parseFaultProfilesEnv(config.faultProfiles),
    });
    // Same fail-fast rule for CONDITIONS and START_POINTS. Both share the
    // fault seed, so one seed reproduces a whole run.
    const seed = () => this.faults.getConfig().seed;
    this.conditions = new ConditionManager({
      now: () => this.now(),
      seed,
      vehicleFacts: (vehicleId) => {
        const vehicle = this.registry.get(vehicleId);
        if (!vehicle) return undefined;
        return { type: vehicle.type, fleetId: this.fleetManager.getVehicleFleetId(vehicleId) };
      },
      vehicleIds: () => this.registry.getAll().keys(),
      conditions: parseConditionsEnv(config.conditions),
    });
    // Published condition members follow the roster and fleet membership.
    const rosterChanged = () => this.conditions.vehiclesChanged();
    this.fleetManager.on("fleet:assigned", rosterChanged);
    this.fleetManager.on("fleet:deleted", rosterChanged);
    this.faults.setLayerSource(this.conditions);
    const startPoints = parseStartPointsEnv(config.startPoints);
    startPoints.forEach((point, i) => {
      if (outsideNetwork(network, point.position)) {
        throw new Error(
          `Invalid START_POINTS:\n  - ${i}.position: outside the road network bounds`
        );
      }
    });
    this.startPoints = new StartPointManager({ startPoints, seed });

    // Attach analytics accumulator to game loop so stats update each tick
    this.gameLoop.analyticsAccumulator = this.analytics;

    // Wire clock hour to RouteManager for speed calculations
    this.routeManager.getClockHour = () => this.clock.getHour();

    // Live remaining-route ETA on every emitted sample, from the route pricing
    // RouteManager already caches. Both egress paths get it: the game loop's
    // per-tick WebSocket sample and the polled `GET /vehicles` snapshot, so the
    // two never disagree.
    const etaProvider = (vehicle: Vehicle) => this.routeManager.etaSecondsFor(vehicle);
    this.gameLoop.etaProvider = etaProvider;
    this.registry.etaProvider = etaProvider;
    const standingReason = (vehicle: Vehicle) => this.standingReason(vehicle);
    this.gameLoop.standingReason = standingReason;
    this.registry.standingReason = standingReason;

    // Forward events from sub-managers to this facade
    this.routeManager.on("direction", (data) => {
      this.emit("direction", data);
      // Track optimal distance when a route is set
      if (data.route?.distance != null) {
        this.analytics.onDirectionSet(data.vehicleId, data.route.distance, {
          approach: this.distanceToRoute(data.vehicleId),
          sameTrip: data.reason === "reroute",
        });
      }
    });
    this.routeManager.on("waypoint:reached", (data) => {
      this.emit("waypoint:reached", data);
      this.analytics.onWaypointReached(data.vehicleId);
    });
    this.routeManager.on("route:completed", (data) => this.emit("route:completed", data));
    this.routeManager.on("vehicle:rerouted", (data) => this.emit("vehicle:rerouted", data));
    // The game-loop tick IS the device's report, so it is the one place device
    // faults are injected: a report can become several samples (duplicate, or
    // a withheld sample released after a newer one) or none at all (dead
    // battery). With no fault profile armed the DTO is forwarded untouched.
    this.gameLoop.on("update", (data: VehicleDTO) => {
      if (!this.faults.isActive()) {
        this.emit("update", data);
        return;
      }
      const now = this.now();
      for (const sample of this.faults.report(data, now)) {
        this.emit("update", sample);
      }
      const silence = this.faults.takeSilence(data, now);
      if (silence) this.emit("update", silence);
    });
    this.gameLoop.on("step", (step: VehicleStep) => {
      this.emit("step", this.faults.isActive() ? this.withoutFaultedPaths(step) : step);
    });
    this.routeManager.onEdgePassed = (vehicle) => {
      this.gameLoop.passedEdge(vehicle);
      this.onNodePassed?.(vehicle.id, vehicle.currentEdge.end.coordinates);
    };
    this.routeManager.onTripFinished = (id) => this.analytics.onTripFinished(id);

    this.init();
  }

  /**
   * Kilometres a vehicle drives before its active route begins. A route starts at
   * the end of the road the vehicle is on, or with that road.
   */
  private distanceToRoute(vehicleId: string): number {
    const vehicle = this.registry.get(vehicleId);
    const first = this.routeManager.getRoute(vehicleId)?.edges[0];
    if (!vehicle || !first) return 0;
    const { currentEdge, progress } = vehicle;
    const covered = first.start.id === currentEdge.start.id ? 0 : 1;
    return (covered - progress) * currentEdge.distance;
  }

  // ─── Initialization ───────────────────────────────────────────────

  private init(): void {
    if (!this.config.adapterURL) {
      this.loadFromData(this.pendingVehicleTypes);
    }
  }

  /**
   * Loads vehicle definitions from the adapter source. When `limit` is a
   * positive number, only the first `limit` source vehicles are taken (used by
   * the headless generator so the requested vehicle count caps the fleet
   * subset); otherwise the whole fleet is loaded.
   */
  public async initFromAdapter(limit?: number): Promise<void> {
    await this.adapterSync.initFromAdapter(
      (id, name, position, type, metadata) => {
        this.addVehicle(id, name, position, type ?? this.pickType(), metadata);
      },
      () => this.loadFromData(),
      limit
    );
  }

  private pickType(): VehicleType {
    return pickRandomType(() => this.random.stream("placement").next());
  }

  private loadFromData(vehicleTypes?: Partial<Record<VehicleType, number>>): void {
    // Priority: explicit vehicleTypes > env VEHICLE_TYPES > weighted default
    const types = vehicleTypes ?? this.config.vehicleTypes;
    const placements = new Map<string, Placement>();
    this.registry.loadFromData(
      types as Partial<Record<VehicleType, number>> | undefined,
      (vehicleId) => this.onVehiclePlaced(vehicleId, placements.get(vehicleId)),
      (vehicleId, type) => {
        const placement = this.placementFor(vehicleId, type);
        if (placement) placements.set(vehicleId, placement);
        return placement;
      }
    );
    this.conditions.vehiclesChanged();
  }

  /**
   * The start point placing a vehicle, if any. One that falls outside the
   * road network (possible only after a map switch, since every way in checks
   * the bounds) is ignored with a warning rather than snapped to the map edge.
   */
  private placementFor(vehicleId: string, type: VehicleType): Placement | undefined {
    const placement = this.startPoints.resolve(vehicleId, type);
    if (placement && outsideNetwork(this.network, placement.position)) {
      logger.warn(
        `Start point for vehicle ${vehicleId} is outside the road network; spawning at random`
      );
      return undefined;
    }
    return placement;
  }

  private addVehicle(
    id: string,
    name: string,
    seedPosition?: [number, number],
    vehicleType: VehicleType = "car",
    metadata?: Record<string, unknown>
  ): void {
    // A matching start point wins over the source-provided position.
    const placement = this.placementFor(id, vehicleType);
    this.registry.addVehicle(
      id,
      name,
      placement?.position ?? seedPosition,
      vehicleType,
      (vehicleId) => this.onVehiclePlaced(vehicleId, placement),
      metadata,
      placement?.heading
    );
    this.conditions.vehiclesChanged();
  }

  /** Registers a freshly placed vehicle's traffic and sends it on its way. */
  private onVehiclePlaced(vehicleId: string, placement?: Placement): void {
    const vehicle = this.registry.get(vehicleId)!;
    this.traffic.enter(vehicle.currentEdge.id);
    this.sendOff(vehicleId, placement?.destination);
  }

  /**
   * Spawns one vehicle mid-run (a scenario's `spawn_vehicles`). A matching
   * start point places it and sends it to its destination, exactly as at boot.
   * Without one it is the plain random spawn: placed on a random edge, routed
   * by the game loop once it moves, as scenario spawns always were.
   */
  public spawnVehicle(
    id: string,
    name: string,
    vehicleType: VehicleType,
    onPlaced?: (vehicleId: string) => void
  ): void {
    const placement = this.placementFor(id, vehicleType);
    this.conditions.vehiclesChanged();
    if (!placement) {
      this.registry.addVehicle(id, name, undefined, vehicleType, (vehicleId) => {
        const vehicle = this.registry.get(vehicleId);
        if (vehicle) this.traffic.enter(vehicle.currentEdge.id);
        onPlaced?.(vehicleId);
      });
      return;
    }
    this.registry.addVehicle(
      id,
      name,
      placement.position,
      vehicleType,
      (vehicleId) => {
        this.onVehiclePlaced(vehicleId, placement);
        onPlaced?.(vehicleId);
      },
      undefined,
      placement.heading
    );
  }

  /** Routes a vehicle to `destination`, or to a random one when none is given or it is unroutable. */
  private sendOff(vehicleId: string, destination?: [number, number]): void {
    if (!destination) {
      this.setRandomDestination(vehicleId);
      return;
    }
    // A relocation or reset while the search runs makes its answer stale; the
    // newer placement routes the vehicle itself, so there is nothing to fall
    // back to.
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) return;
    const generation = this.routeManager.routeGeneration(vehicleId);
    const stale = () => this.routeManager.isStale(vehicleId, vehicle, generation);
    this.routeManager
      .findAndSetRoutes(vehicleId, destination)
      .then((result) => {
        if (!result.route && !stale()) this.setRandomDestination(vehicleId);
      })
      .catch((error) => {
        logger.warn(`Routing vehicle ${vehicleId} to its start destination failed: ${error}`);
        if (!stale()) this.setRandomDestination(vehicleId);
      });
  }

  // ─── Placement and parking ─────────────────────────────────────────

  /**
   * Moves a vehicle to `position` (snapped to the nearest road node) at
   * runtime, dropping its current route, and sends it to `destination` or a
   * random one. With both `heading` and `destination`, the heading picks the
   * starting road and the route to the destination then replaces it, so the
   * destination wins. Returns the vehicle's reported fix, or undefined when
   * there is no such vehicle. Throws {@link OutsideNetworkError} for a
   * position outside the road network. Whether the vehicle is on a job is the
   * caller's check (the REST route and the scenario action both make it).
   */
  public relocate(vehicleId: string, placement: Placement): VehicleDTO | undefined {
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) return undefined;
    if (outsideNetwork(this.network, placement.position)) throw new OutsideNetworkError();
    const edge = this.registry.pickStartEdge(placement.position, placement.heading);
    this.routeManager.dropRoute(vehicleId);
    const previous = this.registry.relocate(vehicleId, edge, placement.heading);
    if (previous) this.traffic.leave(previous.id);
    this.traffic.enter(vehicle.currentEdge.id);
    // A frozen fix or a teleport offset latched before the move describes the
    // old position; the device reports from the new one.
    this.faults.forgetPosition(vehicleId);
    this.gameLoop.forgetPath(vehicleId);
    this.sendOff(vehicleId, placement.destination);
    const fix = this.reportedFix(vehicle);
    this.emit("update", fix);
    return fix;
  }

  /** True while a park condition holds the vehicle. */
  public isParked(vehicleId: string): boolean {
    return this.conditions.parkFor(vehicleId, this.now()) !== undefined;
  }

  /** Job demand a vehicle can carry: its own, or its type's as configured. */
  public capacityOf(vehicleId: string): number {
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) return 0;
    const { type } = vehicle;
    return vehicle.capacity ?? this.config.vehicleCapacity[type] ?? getProfile(type).capacity;
  }

  public setCapacity(vehicleId: string, capacity: number): void {
    const vehicle = this.registry.get(vehicleId);
    if (vehicle) vehicle.capacity = capacity;
  }

  // ─── Reset ────────────────────────────────────────────────────────

  public async reset(fleetSize?: number): Promise<void> {
    const adapterVehicles = await this.adapterSync.fetchAdapterVehicles();

    this.clock.reset();
    this.registry.reset();
    this.routeManager.reset();
    // Occupancy counts belong to the roster being discarded; keeping them
    // would leave phantom congestion (on edges that may not even exist any
    // more after a map switch).
    this.traffic.clear();
    this.trafficFlow.reset();
    this.roadState.reset();
    this.fleets.reset();
    this.analytics.resetStats();
    // Announced after the new roster is in (the announcement is deferred).
    this.conditions.vehiclesChanged();

    if (adapterVehicles) {
      adapterVehicles.forEach((v) => {
        this.addVehicle(v.id, v.name, v.position, v.type ?? this.pickType(), v.metadata);
      });
    } else if (fleetSize === undefined) {
      this.loadFromData(this.pendingVehicleTypes);
    } else if (fleetSize > 0) {
      this.loadFromData(distributeByWeight(fleetSize));
    }

    this.gameLoop.reset();
    this.adapterSync.stopLocationUpdates();
    // Device state (drained batteries, open frozen windows, queued samples) is
    // tied to the previous vehicle roster; the fault CONFIG survives the reset.
    this.faults.reset();
  }

  // ─── Game loop delegation ─────────────────────────────────────────

  public startVehicleMovement(vehicleId: string, intervalMs: number): void {
    this.gameLoop.startVehicleMovement(vehicleId, intervalMs);
  }

  public stopVehicleMovement(vehicleId: string): void {
    this.gameLoop.stopVehicleMovement(vehicleId);
  }

  public isRunning(): boolean {
    return this.gameLoop.isRunning();
  }

  /** Speed the live loop really runs at; see {@link GameLoop.getAchievedMultiplier}. */
  public getAchievedMultiplier(): number {
    return this.gameLoop.getAchievedMultiplier();
  }

  /**
   * Keeps simulated time running at the given interval even with no vehicle to
   * move, so timers and a scenario that spawns its own fleet still work.
   * {@link releaseLoop} ends it.
   */
  public holdLoop(intervalMs: number): void {
    this.gameLoop.hold(intervalMs);
  }

  public releaseLoop(): void {
    this.gameLoop.release();
  }

  /** The fixed-step core this simulation runs on. New per-step behaviour is added here. */
  public get engine(): SimulationEngine {
    return this.gameLoop.engine;
  }

  /** Simulated time and scheduling for anything measured in it. */
  public get timers(): Timers {
    return this.gameLoop.engine.timers;
  }

  /**
   * Advances the simulation by `simMs` of simulated time at once, in steps no
   * longer than the engine allows, moving every registered vehicle. The headless
   * counterpart of the live loop: same steps, no wall clock.
   *
   * Routes asked for on the way are found asynchronously and do not land until
   * the caller yields. `Simulation.advance` waits for them after every step,
   * which is what a reproducible run needs.
   */
  public advance(simMs: number): void {
    const { count, stepMs } = splitIntoSteps(simMs);
    for (let i = 0; i < count; i++) this.step(stepMs);
  }

  /** Runs exactly one engine step over the whole roster. */
  public step(stepMs: number): void {
    this.engine.step(stepMs, this.registry.getAll().values());
  }

  // ─── Adapter sync delegation ──────────────────────────────────────

  public startLocationUpdates(intervalMs: number): void {
    this.adapterSync.startLocationUpdates(
      intervalMs,
      () => this.registry.getAll().values(),
      // With faults armed the push carries the DEVICE's samples (in emission
      // order, duplicates and reordering intact) instead of a snapshot of true
      // positions. Samples still queued when the layer disarms go out on the
      // next push rather than waiting for the layer to be armed again.
      // Returning null keeps the original snapshot behavior.
      () => (this.faults.isActive() || this.faults.hasQueued() ? this.drainDeviceTelemetry() : null)
    );
  }

  /**
   * The adapter push while the fault layer is armed: every queued device
   * sample, plus one snapshot sample for each vehicle the queue says nothing
   * about. Without the latter, arming a profile (or a condition) for a few
   * vehicles would silently drop every other vehicle from the push.
   *
   * A vehicle with queued samples gets no snapshot: they already carry its
   * newest report. A faulted device that has reported and queued nothing is
   * silent this window (lost uplink, dead battery, its own cadence) and gets
   * no snapshot either. A vehicle whose profile arrived after its last report
   * has no device yet, so it is snapshotted like an unprofiled one.
   */
  private drainDeviceTelemetry(): VehicleDTO[] {
    const samples = this.faults.drainTelemetry();
    const covered = new Set(samples.map((s) => s.id));
    const now = this.now();
    for (const dto of this.registry.getAllSerialized()) {
      if (covered.has(dto.id)) continue;
      if (!this.faults.hasProfile(dto.id, now) || !this.faults.hasDevice(dto.id)) {
        samples.push(dto);
      }
    }
    return samples;
  }

  public stopLocationUpdates(): void {
    this.adapterSync.stopLocationUpdates();
  }

  // ─── Options ──────────────────────────────────────────────────────

  public setOptions(
    options: Partial<StartOptions & { vehicleTypes?: Partial<Record<VehicleType, number>> }>
  ): void {
    const { vehicleTypes, ...startOptions } = options;
    if (vehicleTypes) {
      this.pendingVehicleTypes = vehicleTypes;
    }
    const prevSyncInterval = this.options.adapterSyncInterval;
    this.options = { ...this.options, ...startOptions };
    this.trafficFlow.setEnabled(this.trafficModel === "realistic");

    // setGameLoopIntervalMs restarts the running loop itself when the
    // interval actually changes, so no separate restartGameLoop call is
    // needed here.
    this.gameLoop.setGameLoopIntervalMs(this.options.updateInterval);

    // Restart the adapter-sync timer at the new cadence if it changed while a
    // run with a configured adapter is in flight.
    if (
      startOptions.adapterSyncInterval &&
      startOptions.adapterSyncInterval !== prevSyncInterval &&
      this.config.adapterURL &&
      this.gameLoop.getActiveVehicles().size > 0
    ) {
      this.startLocationUpdates(this.options.adapterSyncInterval);
    }

    this.emit("options", this.options);
  }

  public getOptions(): StartOptions {
    return this.options;
  }

  public getVehicleProfiles() {
    return VEHICLE_PROFILES;
  }

  // ─── Vehicle queries (facade) ─────────────────────────────────────

  public hasVehicle(vehicleId: string): boolean {
    return this.registry.has(vehicleId);
  }

  /**
   * The roster as its devices report it. With `lanes`, for a client that draws it,
   * also where on the road each vehicle is.
   */
  public getVehicles({ lanes = false } = {}): VehicleDTO[] {
    const vehicles = this.registry.getAllSerialized();
    if (lanes) {
      for (const dto of vehicles) {
        const vehicle = this.registry.get(dto.id);
        if (vehicle) dto.laneOffset = this.lanes.offsetOf(vehicle);
      }
    }
    if (!this.faults.isActive()) return vehicles;
    // Project each device's currently-reported fix so a polling reader sees the
    // frozen/teleported/stale position the stream is reporting, not the truth.
    // Callers that need the truth instead want {@link getTrueVehicles}.
    const now = this.now();
    return vehicles.map((vehicle) => this.faults.view(vehicle, now));
  }

  /**
   * The roster at its TRUE positions, with no device-fault projection.
   *
   * {@link getVehicles} answers "what is the fleet reporting?", which is the
   * right question for every observer surface — the WS feed, `GET /vehicles`,
   * the adapter push — because a fault the observer cannot see is not a fault.
   * This answers "where is the fleet?", which is what the simulator's own
   * internal decisions need: it authors the scenario rather than consuming it,
   * so a spoofed or frozen device must not move a vehicle for them. Its one
   * caller today is job assignment; see `JobManager.pickVehicle`.
   */
  public getTrueVehicles(): VehicleDTO[] {
    return this.registry.getAllSerialized();
  }

  /**
   * Per-vehicle source metadata (e.g. `{ devices: [{ id, deviceType }] }`) keyed
   * by vehicle id, for vehicles that carried it from the source. Used by the
   * headless generator to record the real GPS device mapping once in the header
   * so replay/emit can fan out to the real device ids.
   */
  public getVehicleMetadata(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [id, vehicle] of this.registry.getAll()) {
      if (vehicle.sourceMetadata !== undefined) {
        out[id] = vehicle.sourceMetadata;
      }
    }
    return out;
  }

  /**
   * Every routed vehicle's whole-route ETA and breakdown, repriced at the
   * network's current state. See {@link RouteManager.getEtaUpdates}.
   */
  public getEtaUpdates(): VehicleEtaUpdate[] {
    return this.routeManager.getEtaUpdates();
  }

  /** Every active route. See {@link RouteManager.getDirections}. */
  public getDirections(options?: { edges?: boolean }): Direction[] {
    return this.routeManager.getDirections(options);
  }

  /** The active routes one at a time. See {@link RouteManager.eachDirection}. */
  public eachDirection(options?: { edges?: boolean }): Generator<Direction, void> {
    return this.routeManager.eachDirection(options);
  }

  /** One vehicle's whole trip. See {@link RouteManager.getDirection}. */
  public getDirection(vehicleId: string): Direction | undefined {
    return this.routeManager.getDirection(vehicleId);
  }

  // ─── Route delegation ─────────────────────────────────────────────

  public async findAndSetRoutes(
    vehicleId: string,
    destination: [number, number]
  ): Promise<DirectionResult> {
    return this.routeManager.findAndSetRoutes(vehicleId, destination);
  }

  public async findAndSetWaypointRoutes(
    vehicleId: string,
    waypoints: Waypoint[]
  ): Promise<DirectionResult> {
    return this.routeManager.findAndSetWaypointRoutes(vehicleId, waypoints);
  }

  /** Whether a stop at `position` is on, or close to, roads the fleet can reach. */
  public canServe(position: [number, number]): boolean {
    return this.network.findStopNode(position) !== null;
  }

  /** Non-mutating routing probe used for job-assignment scoring. */
  public async estimateTo(
    vehicleId: string,
    destination: [number, number]
  ): Promise<{ etaSeconds: number; distanceKm: number } | null> {
    return this.routeManager.estimateTo(vehicleId, destination);
  }

  // ─── Fleet assignment ─────────────────────────────────────────────

  public assignVehicleToFleet(vehicleId: string, fleetId: string): boolean {
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) return false;
    try {
      this.fleets.assignVehicles(fleetId, [vehicleId]);
      vehicle.fleetId = fleetId;
      this.emit("update", this.reportedFix(vehicle));
      return true;
    } catch {
      return false;
    }
  }

  public unassignVehicleFromFleet(vehicleId: string): boolean {
    const vehicle = this.registry.get(vehicleId);
    if (!vehicle) return false;
    const fleetId = this.fleets.getVehicleFleetId(vehicleId);
    if (!fleetId) return false;
    try {
      this.fleets.unassignVehicles(fleetId, [vehicleId]);
      vehicle.fleetId = undefined;
      this.emit("update", this.reportedFix(vehicle));
      return true;
    } catch {
      return false;
    }
  }

  // ─── Incident delegation ──────────────────────────────────────────

  public handleIncidentCreated(incident: Incident): void {
    this.routeManager.handleIncidentCreated(incident);
  }

  public handleIncidentCleared(_incidentId: string): void {
    this.routeManager.handleIncidentCleared(_incidentId);
  }

  /** See {@link RouteManager.forgetIncidents}. */
  public forgetIncidents(): void {
    this.routeManager.forgetIncidents();
  }

  // ─── Network & Traffic ────────────────────────────────────────────

  public getNetwork(): RoadNetwork {
    return this.network;
  }

  public getTrafficProfile(): TrafficProfile {
    return this.traffic.getProfile();
  }

  public setTrafficProfile(profile: TrafficProfile): void {
    this.traffic.setProfile(profile);
  }

  /** How every road runs now; see `RoadState`. */
  public getTrafficSnapshot(): Promise<TrafficSnapshot> {
    return this.roadState.getSnapshot();
  }

  /** How vehicles drive at the moment. */
  public get trafficModel(): TrafficModel {
    return this.options.trafficModel ?? "simple";
  }

  /** Plan and current state of every traffic signal; none in the simple model. */
  public getSignals(): SignalsDTO {
    return {
      model: this.trafficModel,
      timeline: this.now(),
      driveSide: this.network.driveSide,
      signals: this.trafficFlow.getSignals(),
    };
  }

  /** Stops, delays and queues since the last reset, or since `tally` was started. */
  public getTrafficStats(tally?: TrafficTally): TrafficStatsDTO {
    return { model: this.trafficModel, ...this.trafficFlow.getStats(tally) };
  }

  // ─── Internal helpers ─────────────────────────────────────────────

  /**
   * DTO for an out-of-band `update` frame (e.g. a fleet reassignment), carrying
   * the device's currently-reported fix rather than the true one. Without this
   * a frozen or dead device would appear to jump back to reality whenever
   * something other than the game loop emitted a frame for it.
   */
  private reportedFix(vehicle: Vehicle): VehicleDTO {
    // Carries the live ETA like a game-loop sample does: clients replace the
    // whole DTO on each frame, so omitting it here would blank the vehicle's
    // ETA until the next tick.
    const dto = serializeVehicle(
      vehicle,
      undefined,
      this.routeManager.etaSecondsFor(vehicle),
      this.lanes.offsetOf(vehicle),
      this.standingReason(vehicle)
    );
    return this.faults.isActive() ? this.faults.view(dto, this.now()) : dto;
  }

  /** Why a vehicle stands still. A parked one is told by its condition. */
  private standingReason(vehicle: Vehicle): StandingReason | undefined {
    if (this.conditions.hasAny() && this.isParked(vehicle.id)) return undefined;
    return this.routeManager.standingReason(vehicle);
  }

  /** A faulted device does not report where its vehicle really drove. */
  private withoutFaultedPaths(step: VehicleStep): VehicleStep {
    const now = this.now();
    return {
      ...step,
      paths: new Map([...step.paths].filter(([id]) => !this.faults.hasProfile(id, now))),
    };
  }

  /** The run's simulated timestamp. See {@link RouteManager.currentTime}. */
  private now(): number {
    return this.routeManager.currentTime();
  }

  private setRandomDestination(vehicleId: string): void {
    this.routeManager.setRandomDestination(vehicleId);
  }

  private updateVehicle(vehicle: Vehicle, deltaMs: number): void {
    this.registry.vehiclesMoved();
    // Parked: hold position at speed 0 and leave the route untouched, so the
    // vehicle carries on from where it stopped once the condition ends.
    if (this.conditions.hasAny() && this.isParked(vehicle.id)) {
      vehicle.speed = 0;
      return;
    }
    this.routeManager.updateVehicle(vehicle, deltaMs, this.options);
  }
}
