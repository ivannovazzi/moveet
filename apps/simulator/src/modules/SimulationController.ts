import type { VehicleManager } from "./VehicleManager";
import type { IncidentManager } from "./IncidentManager";
import type { SimulationClock } from "./SimulationClock";
import { ReplayManager } from "./ReplayManager";
import type { ResetPayload, VehicleDirection } from "@moveet/shared-types";
import type {
  ClockState,
  DirectionRequest,
  DirectionResult,
  Incident,
  RecordingHeader,
  ReplayStatus,
  SimulationStatus,
  StartOptions,
  TrafficProfile,
  VehicleDTO,
} from "../types";
import { config, type AppConfig } from "../utils/config";
import { wallTimers, type TimerHandle } from "../utils/timers";
import { randomUUID } from "crypto";
import EventEmitter from "events";

type EventEmitterMap = {
  updateStatus: [SimulationStatus];
  reset: [ResetPayload];
  "replay:status": [ReplayStatus];
  replayVehicle: [unknown];
  replayDirection: [unknown];
  "replayIncident:created": [unknown];
  "replayIncident:cleared": [unknown];
  replayHeatzones: [unknown];
  "replayWaypoint:reached": [unknown];
  "replayRoute:completed": [unknown];
  "replayVehicle:rerouted": [unknown];
  "replayGeofence:event": [unknown];
  "replaySimulation:start": [unknown];
  "replaySimulation:stop": [unknown];
  "replaySimulation:reset": [unknown];
  clock: [ClockState];
};

/**
 * Simulated ms between checks for expired incidents. One engine step at most, so
 * an incident ends within a step of its authored duration.
 */
const INCIDENT_CLEANUP_INTERVAL_MS = 1_000;

/**
 * Real ms between `clock` broadcasts while running, so clients can count down
 * simulated deadlines. Between two of them they extrapolate.
 */
const CLOCK_BROADCAST_INTERVAL_MS = 2_000;

export class SimulationController extends EventEmitter<EventEmitterMap> {
  private _ready = false;
  private incidentManager?: IncidentManager;
  private _mode: "live" | "replay" = "live";
  private replayManager?: ReplayManager;
  /** The replay whose recording is being read. Until it is, nothing live changes. */
  private loadingReplay?: ReplayManager;
  /** The replay stopped a running simulation, and nobody stopped or reset it since. */
  private resumeAfterReplay = false;
  /** Tells a restarted simulator from the one a client was connected to before. */
  private readonly instanceId = randomUUID();
  /** Resets so far, for a client that was not connected to hear one. */
  private resets = 0;
  /** The routes the replay has announced and not completed, by vehicle. */
  private replayDirections = new Map<string, VehicleDirection>();

  // Bound listener references for proper cleanup on stop/reset
  private _onIncidentCreated?: (incident: Incident) => void;
  private _onIncidentCleared?: (cleared: { id: string }) => void;
  private _onClockHourChanged?: (hour: number, timeOfDay: string) => void;
  private clockBroadcast?: TimerHandle;

  constructor(
    private vehicleManager: VehicleManager,
    incidentManager?: IncidentManager,
    private readonly settings: Pick<AppConfig, "adapterURL"> = config
  ) {
    super();
    this.incidentManager = incidentManager;
    // When no adapter is configured, vehicles are loaded synchronously
    // in the VehicleManager constructor, so we're immediately ready.
    if (!this.settings.adapterURL) {
      this._ready = true;
    }
  }

  /**
   * Returns the current simulation mode: 'live' or 'replay'.
   */
  public get mode(): "live" | "replay" {
    return this._mode;
  }

  /**
   * Marks the simulation as ready after async initialization completes.
   * Called from main() after initFromAdapter() resolves.
   */
  public markReady(): void {
    this._ready = true;
    this.emit("updateStatus", this.getStatus());
  }

  /**
   * Gets the current simulation status including runtime state and configuration.
   *
   * @returns Current simulation status with running state and update interval
   *
   * @example
   * const status = controller.getStatus();
   * console.log(`Simulation running: ${status.running}`);
   * console.log(`Update interval: ${status.interval}ms`);
   */
  getStatus(): SimulationStatus {
    const clockState = this.vehicleManager.clock.getState();
    const routingError = this.vehicleManager.getNetwork().routingError;
    return {
      interval: this.vehicleManager.getOptions().updateInterval,
      running: this.vehicleManager.isRunning(),
      ready: this._ready,
      instanceId: this.instanceId,
      resets: this.resets,
      ...(routingError && { routingError: routingError.message }),
      clock: {
        currentTime: clockState.currentTime.toISOString(),
        speedMultiplier: clockState.speedMultiplier,
        hour: clockState.hour,
        timeOfDay: clockState.timeOfDay,
        timeline: clockState.timeline,
        achievedMultiplier: this.vehicleManager.getAchievedMultiplier(),
      },
    };
  }

  /**
   * Gets the current vehicle update interval in milliseconds.
   *
   * @returns Update interval in milliseconds
   */
  public getInterval(): number {
    return this.vehicleManager.getOptions().updateInterval;
  }

  /**
   * Resets the simulation to its initial state.
   * Stops all vehicle movements, clears routes, and reinitializes vehicles.
   * Emits 'updateStatus' event after reset completes.
   *
   * @param fleetSize - Synthetic vehicles to load, for this reset only. Default: the configured fleet
   * @returns Promise that resolves when reset is complete
   *
   * @example
   * await controller.reset();
   * console.log('Simulation reset to initial state');
   */
  async reset(fleetSize?: number): Promise<void> {
    this._ready = false;
    this.stop();
    if (this.incidentManager) {
      this.incidentManager.clearAll();
      this.vehicleManager.getNetwork().clearIncidentEdges();
    }
    await this.vehicleManager.reset(fleetSize);
    this._ready = true;
    this.resets += 1;
    this.emit("reset", {
      vehicles: this.vehicleManager.getVehicles({ lanes: true }),
      directions: this.vehicleManager.getDirections(),
    });
    this.emit("updateStatus", this.getStatus());
    this.announceClock();
  }

  /**
   * Starts the simulation with optional configuration overrides.
   * Begins vehicle movement updates and adapter synchronization (if ADAPTER_URL is configured).
   * Heat zones are not generated here — they are manual/API-driven.
   * Emits 'updateStatus' event after start completes.
   *
   * @param options - Optional partial configuration to override defaults
   * @returns Promise that resolves when simulation has started
   *
   * @example
   * await controller.start({ updateInterval: 1000, maxSpeed: 80 });
   * console.log('Simulation started with custom speed limit');
   */
  async start(options: Partial<StartOptions>): Promise<void> {
    this.vehicleManager.setOptions(options);

    // Clean up any listener from a previous start() to prevent accumulation
    this.stopClockBroadcast();

    const intervalMs = this.vehicleManager.getOptions().updateInterval;

    for (const v of this.vehicleManager.getVehicles()) {
      this.vehicleManager.startVehicleMovement(v.id, intervalMs);
    }
    // Simulated time runs even with an empty roster: a scenario may be about to
    // spawn one.
    this.vehicleManager.holdLoop(intervalMs);

    if (this.settings.adapterURL) {
      this.vehicleManager.startLocationUpdates(
        this.vehicleManager.getOptions().adapterSyncInterval
      );
    }

    this.connectIncidents();

    // Heat zones are fully manual/API-driven: the simulation starts with none,
    // and zones appear only via the /heatzones REST endpoints. There is no
    // startup auto-generate and no regeneration timer.

    // Wire clock hour:changed to broadcast clock events. Only emit when the
    // clock state is actually present so consumers never receive an undefined
    // clock payload over the wire.
    this._onClockHourChanged = (_hour: number, _timeOfDay: string) => this.announceClock();
    this.vehicleManager.clock.on("hour:changed", this._onClockHourChanged);
    let { routingError } = this.getStatus();
    this.clockBroadcast = wallTimers.setInterval(() => {
      this.announceClock();
      // Workers can also give up, or be built, in the middle of a run.
      const status = this.getStatus();
      if (status.routingError === routingError) return;
      routingError = status.routingError;
      this.emit("updateStatus", status);
    }, CLOCK_BROADCAST_INTERVAL_MS);

    this.emit("updateStatus", this.getStatus());
  }

  /**
   * Broadcasts the clock now. The regular broadcast runs only while the
   * simulation does, so whatever changes the clock has to say so itself.
   */
  public announceClock(): void {
    const { clock } = this.getStatus();
    if (clock) this.emit("clock", clock);
  }

  private stopClockBroadcast(): void {
    if (this._onClockHourChanged) {
      this.vehicleManager.clock.removeListener("hour:changed", this._onClockHourChanged);
      this._onClockHourChanged = undefined;
    }
    if (this.clockBroadcast) wallTimers.clear(this.clockBroadcast);
    this.clockBroadcast = undefined;
  }

  /**
   * Makes incidents act on the simulation: routing avoids them, vehicles on
   * them slow down, vehicles heading for them reroute, and they expire. Those
   * already active take effect too. Called by {@link start}; a headless run,
   * which never starts the live loop, calls it directly.
   */
  public connectIncidents(): void {
    const { incidentManager } = this;
    if (!incidentManager) return;
    this.disconnectIncidents();

    this._onIncidentCreated = (incident: Incident) => {
      this.rebuildIncidentEdges();
      this.vehicleManager.handleIncidentCreated(incident);
    };
    this._onIncidentCleared = ({ id }) => {
      this.rebuildIncidentEdges();
      this.vehicleManager.handleIncidentCleared(id);
    };
    incidentManager.on("incident:created", this._onIncidentCreated);
    incidentManager.on("incident:cleared", this._onIncidentCleared);

    // Created (or cleared) while nothing was listening, or restored at startup.
    this.rebuildIncidentEdges();
    this.vehicleManager.forgetIncidents();
    for (const incident of incidentManager.getActiveIncidents()) {
      this.vehicleManager.handleIncidentCreated(incident);
    }
    incidentManager.startCleanup(INCIDENT_CLEANUP_INTERVAL_MS);
  }

  private disconnectIncidents(): void {
    const { incidentManager } = this;
    if (!incidentManager) return;
    incidentManager.stopCleanup();
    if (this._onIncidentCreated) {
      incidentManager.removeListener("incident:created", this._onIncidentCreated);
      this._onIncidentCreated = undefined;
    }
    if (this._onIncidentCleared) {
      incidentManager.removeListener("incident:cleared", this._onIncidentCleared);
      this._onIncidentCleared = undefined;
    }
  }

  /**
   * Returns the SimulationClock instance from the VehicleManager.
   */
  public getClock(): SimulationClock {
    return this.vehicleManager.clock;
  }

  /** Sets the tempo and says so at once, for when nobody asked through `POST /clock`. */
  public setTempo(speedMultiplier: number): void {
    this.vehicleManager.clock.setSpeedMultiplier(speedMultiplier);
    this.announceClock();
  }

  /**
   * Returns the current traffic profile.
   */
  public getTrafficProfile(): TrafficProfile {
    return this.vehicleManager.getTrafficProfile();
  }

  /**
   * Sets the active traffic profile.
   */
  public setTrafficProfile(profile: TrafficProfile): void {
    this.vehicleManager.setTrafficProfile(profile);
  }

  /**
   * Sets destinations for one or more vehicles.
   * Each vehicle will calculate and follow a route to its assigned destination.
   *
   * @param requests - Array of direction requests, each containing vehicle ID and destination coordinates
   * @returns Promise that resolves when all routes have been calculated and set
   *
   * @example
   * await controller.setDirections([
   *   { id: 'vehicle-1', lat: 45.5017, lng: -73.5673 },
   *   { id: 'vehicle-2', lat: 45.5088, lng: -73.5878 }
   * ]);
   */
  async setDirections(requests: DirectionRequest[]): Promise<DirectionResult[]> {
    const results: DirectionResult[] = [];
    for (const request of requests) {
      const { id, lat, lng, waypoints } = request;
      if (waypoints && waypoints.length > 0) {
        // Multi-stop routing: convert WaypointRequest[] to Waypoint[]
        const waypointPositions = waypoints.map((wp) => ({
          position: [wp.lat, wp.lng] as [number, number],
          dwellTime: wp.dwellTime,
          label: wp.label,
        }));
        const result = await this.vehicleManager.findAndSetWaypointRoutes(id, waypointPositions);
        results.push(result);
      } else {
        // Single-destination routing (backward compat)
        const result = await this.vehicleManager.findAndSetRoutes(id, [lat, lng]);
        results.push(result);
      }
    }
    return results;
  }

  /**
   * Stops all simulation activity.
   * Halts vehicle movement updates and adapter synchronization.
   * Emits 'updateStatus' event after stop completes.
   *
   * @example
   * controller.stop();
   * console.log('Simulation stopped');
   */
  public stop(): void {
    this.resumeAfterReplay = false;

    // Remove event listeners registered by start() to prevent accumulation
    this.disconnectIncidents();

    this.stopClockBroadcast();

    // Stop all vehicle updates
    for (const v of this.vehicleManager.getVehicles()) {
      this.vehicleManager.stopVehicleMovement(v.id);
    }
    this.vehicleManager.releaseLoop();
    // Stop location updates
    this.vehicleManager.stopLocationUpdates();

    this.emit("updateStatus", this.getStatus());
  }

  /**
   * Updates simulation configuration options.
   * Emits 'updateStatus' event after options are applied.
   *
   * @param options - Complete simulation options configuration
   * @returns Promise that resolves when options have been applied
   *
   * @example
   * await controller.setOptions({
   *   updateInterval: 500,
   *   minSpeed: 30,
   *   maxSpeed: 70,
   * });
   */
  async setOptions(options: StartOptions): Promise<void> {
    this.vehicleManager.setOptions(options);
    this.emit("updateStatus", this.getStatus());
  }

  /**
   * Gets the current simulation configuration options.
   *
   * @returns Current simulation options including speeds, intervals, and adapter settings
   */
  public getOptions(): StartOptions {
    return this.vehicleManager.getOptions();
  }

  /**
   * Gets all vehicles in the simulation with their current state.
   *
   * @returns Array of vehicle DTOs containing position, speed, status, and flags
   *
   * @example
   * const vehicles = controller.getVehicles();
   * console.log(`Total vehicles: ${vehicles.length}`);
   */
  public getVehicles(): VehicleDTO[] {
    return this.vehicleManager.getVehicles();
  }

  /**
   * Returns the IncidentManager instance, if one was provided.
   */
  public getIncidentManager(): IncidentManager | undefined {
    return this.incidentManager;
  }

  // ─── Replay Mode ────────────────────────────────────────────────────

  /**
   * Starts replay mode: loads the recording file, stops the live simulation if
   * running, and begins playback. A recording that cannot be read leaves the
   * live simulation (or the replay in progress) as it was. ReplayManager events
   * are forwarded as SimulationController events so the WS broadcaster picks
   * them up.
   *
   * @param filePath - Path to the NDJSON recording file
   * @param speed - Playback speed multiplier (default: 1.0)
   * @returns The recording header metadata
   */
  async startReplay(filePath: string, speed?: number): Promise<RecordingHeader> {
    if (this.loadingReplay) {
      throw new Error("Replay start already in progress");
    }
    const replay = new ReplayManager();
    this.loadingReplay = replay;
    let header: RecordingHeader;
    try {
      header = await replay.loadRecording(filePath);
      // stopReplay() while the file was being read.
      if (this.loadingReplay !== replay) {
        replay.stopReplay();
        throw new Error("Replay stopped before it started");
      }
    } finally {
      if (this.loadingReplay === replay) this.loadingReplay = undefined;
    }

    this.dropReplay();
    const resume = this.resumeAfterReplay || this.vehicleManager.isRunning();
    if (this.vehicleManager.isRunning()) this.stop();
    this.resumeAfterReplay = resume;

    this._mode = "replay";
    this.replayDirections.clear();
    this.replayManager = replay;
    this.wireReplayEvents(replay);
    replay.startReplay(speed);

    return header;
  }

  /** Ends the replay in progress without saying so. */
  private dropReplay(): void {
    if (!this.replayManager) return;
    this.replayManager.removeAllListeners();
    this.replayManager.stopReplay();
    this.replayManager = undefined;
  }

  /**
   * Pauses the current replay.
   */
  pauseReplay(): void {
    if (this._mode !== "replay" || !this.replayManager) return;
    this.replayManager.pauseReplay();
  }

  /**
   * Resumes the current replay from its paused position.
   */
  resumeReplay(): void {
    if (this._mode !== "replay" || !this.replayManager) return;
    this.replayManager.resumeReplay();
  }

  /**
   * Stops replay mode and returns to live mode. A simulation that ran until the
   * replay stopped it runs again, unless it was stopped or reset meanwhile.
   */
  stopReplay(): void {
    this.loadingReplay = undefined;
    this.dropReplay();
    this._mode = "live";
    if (this.resumeAfterReplay) {
      this.resumeAfterReplay = false;
      void this.start({});
    }
    this.emit("replay:status", { mode: "live" });
  }

  /**
   * Seeks to a specific timestamp in the recording.
   *
   * @param timestamp - Target timestamp in ms offset from the start of the recording
   */
  seekReplay(timestamp: number): void {
    if (this._mode !== "replay" || !this.replayManager) return;
    // The seek announces every route in force at its target.
    this.replayDirections.clear();
    this.replayManager.seekTo(timestamp);
  }

  /**
   * Changes playback speed without restarting the replay.
   */
  setReplaySpeed(speed: number): void {
    if (this._mode !== "replay" || !this.replayManager) return;
    this.replayManager.setSpeed(speed);
  }

  /**
   * Returns the current replay status, or a default live status if not in replay mode.
   */
  getReplayStatus(): ReplayStatus {
    if (this.replayManager) {
      return this.replayManager.getStatus();
    }
    return { mode: "live" };
  }

  /**
   * The routes on clients' maps while a recording plays, by vehicle; undefined
   * outside a replay. The live ones belong to a simulation nobody is watching.
   */
  getReplayDirections(): ReadonlyMap<string, VehicleDirection> | undefined {
    return this._mode === "replay" ? this.replayDirections : undefined;
  }

  /**
   * Wires ReplayManager events to SimulationController events
   * so the WS broadcaster can forward them to clients.
   */
  private wireReplayEvents(rm: ReplayManager): void {
    const forwardEvents = [
      ["vehicle", "replayVehicle"],
      ["direction", "replayDirection"],
      ["incident:created", "replayIncident:created"],
      ["incident:cleared", "replayIncident:cleared"],
      ["heatzones", "replayHeatzones"],
      ["waypoint:reached", "replayWaypoint:reached"],
      ["route:completed", "replayRoute:completed"],
      ["vehicle:rerouted", "replayVehicle:rerouted"],
      ["geofence:event", "replayGeofence:event"],
      ["simulation:start", "replaySimulation:start"],
      ["simulation:stop", "replaySimulation:stop"],
      ["simulation:reset", "replaySimulation:reset"],
    ] as const;

    for (const [source, target] of forwardEvents) {
      rm.on(source, (data: unknown) => {
        (this.emit as (event: string, ...args: unknown[]) => boolean)(target, data);
      });
    }

    rm.on("direction", (data) => {
      const direction = data as VehicleDirection;
      this.replayDirections.set(direction.vehicleId, direction);
    });
    rm.on("route:completed", (data) => {
      this.replayDirections.delete((data as { vehicleId: string }).vehicleId);
    });

    rm.on("replay:status", (status: ReplayStatus) => {
      this.emit("replay:status", status);
    });

    rm.on("replayEnd", () => {
      this.stopReplay();
    });
  }

  /**
   * Rebuilds the edge speed-factor map from all active incidents and
   * pushes it into the road network. If no incidents remain, clears the map.
   */
  private rebuildIncidentEdges(): void {
    if (!this.incidentManager) return;

    const incidents = this.incidentManager.getActiveIncidents();
    const edgeSpeedFactors = new Map<string, number>();

    for (const incident of incidents) {
      for (const edgeId of incident.edgeIds) {
        const current = edgeSpeedFactors.get(edgeId);
        if (current === undefined || incident.speedFactor < current) {
          edgeSpeedFactors.set(edgeId, incident.speedFactor);
        }
      }
    }

    const network = this.vehicleManager.getNetwork();
    if (edgeSpeedFactors.size === 0) {
      network.clearIncidentEdges();
    } else {
      network.setIncidentEdges(edgeSpeedFactors);
    }
  }
}
