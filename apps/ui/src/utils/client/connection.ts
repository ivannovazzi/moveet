import type { ClientDeps } from "./types";
import { VEHICLE_FRAME_CHANNEL, type ConnectionStateListener } from "../wsClient";
import type {
  StartOptions,
  SimulationStatus,
  VehicleDTO,
  VehicleDirection as Direction,
  VehicleEtaUpdate,
  Heatzone,
} from "@/types";
import type { MapStatusPayload, ResetPayload } from "../wsTypes";
import { isValidVehicleDTO, type MapJob, type VehicleFrame } from "@moveet/shared-types";

/**
 * WebSocket lifecycle + core real-time channels (vehicle/status/options/
 * heatzones/direction/reset) and connection-state observation.
 */
export class ConnectionSegment {
  /** Set once we have logged a dropped invalid vehicle, to avoid console spam. */
  private warnedInvalidVehicle = false;

  constructor(private deps: ClientDeps) {
    this.connectWebSocket = this.connectWebSocket.bind(this);
    this.retryConnection = this.retryConnection.bind(this);
    this.disconnect = this.disconnect.bind(this);
    this.onConnect = this.onConnect.bind(this);
    this.offConnect = this.offConnect.bind(this);
    this.onDisconnect = this.onDisconnect.bind(this);
    this.offDisconnect = this.offDisconnect.bind(this);
    this.onConnectionStateChange = this.onConnectionStateChange.bind(this);
    this.onVehicle = this.onVehicle.bind(this);
    this.offVehicle = this.offVehicle.bind(this);
    this.onStatus = this.onStatus.bind(this);
    this.offStatus = this.offStatus.bind(this);
    this.onOptions = this.onOptions.bind(this);
    this.offOptions = this.offOptions.bind(this);
    this.onHeatzones = this.onHeatzones.bind(this);
    this.offHeatzones = this.offHeatzones.bind(this);
    this.onMap = this.onMap.bind(this);
    this.offMap = this.offMap.bind(this);
    this.onMapJob = this.onMapJob.bind(this);
    this.offMapJob = this.offMapJob.bind(this);
    this.onDirection = this.onDirection.bind(this);
    this.offDirection = this.offDirection.bind(this);
    this.onEta = this.onEta.bind(this);
    this.offEta = this.offEta.bind(this);
    this.onReset = this.onReset.bind(this);
    this.offReset = this.offReset.bind(this);
  }

  connectWebSocket(): void {
    this.deps.ws.connect();
  }

  /** Reset the reconnect attempt counter and try connecting again. */
  retryConnection(): void {
    this.deps.ws.retry();
  }

  disconnect(): void {
    this.deps.ws.disconnect();
  }

  onConnect(handler: () => void): void {
    this.deps.ws.on("connect", handler);
  }

  offConnect(handler?: () => void): void {
    this.deps.ws.off("connect", handler);
  }

  onDisconnect(handler: () => void): void {
    this.deps.ws.on("disconnect", handler);
  }

  offDisconnect(handler?: () => void): void {
    this.deps.ws.off("disconnect", handler);
  }

  onConnectionStateChange(listener: ConnectionStateListener): () => void {
    return this.deps.ws.onConnectionStateChange(listener);
  }

  /**
   * Vehicle updates, one by one as they arrive in JSON messages and a batch at
   * a time as they arrive in binary frames. Which of the two a server sends is
   * its choice, so a consumer has to handle both.
   */
  onVehicle(
    handler: (vehicle: VehicleDTO) => void,
    frameHandler?: (frame: VehicleFrame) => void
  ): void {
    // Guard the vehicle hot path: drop any vehicle with non-finite
    // position/speed/heading so NaN/Infinity never reaches the GL layer.
    // Log at most once per session to avoid console spam under a bad feed.
    const safeHandle = (v: VehicleDTO) => {
      if (isValidVehicleDTO(v)) {
        handler(v);
      } else if (!this.warnedInvalidVehicle) {
        this.warnedInvalidVehicle = true;
        console.warn("Dropping vehicle update with non-finite position/speed/heading:", v);
      }
    };
    this.deps.ws.on<VehicleDTO>("vehicle", safeHandle);
    this.deps.ws.on<VehicleDTO[]>("vehicles", (vehicles) => {
      for (const v of vehicles) safeHandle(v);
    });
    // No such guard here: the frame's fields cannot hold a non-finite number.
    if (frameHandler) this.deps.ws.on<VehicleFrame>(VEHICLE_FRAME_CHANNEL, frameHandler);
  }

  offVehicle(): void {
    this.deps.ws.off("vehicle");
    this.deps.ws.off("vehicles");
    this.deps.ws.off(VEHICLE_FRAME_CHANNEL);
  }

  onStatus(handler: (status: SimulationStatus) => void): void {
    this.deps.ws.on("status", handler);
  }

  offStatus(handler?: (status: SimulationStatus) => void): void {
    this.deps.ws.off("status", handler);
  }

  onOptions(handler: (opts: StartOptions) => void): void {
    this.deps.ws.on("options", handler);
  }

  offOptions(handler?: (opts: StartOptions) => void): void {
    this.deps.ws.off("options", handler);
  }

  onHeatzones(handler: (heatzones: Heatzone[]) => void): void {
    this.deps.ws.on("heatzones", handler);
  }

  offHeatzones(handler?: (heatzones: Heatzone[]) => void): void {
    this.deps.ws.off("heatzones", handler);
  }

  /** Map library status: a switch started, finished (`active`) or failed. */
  onMap(handler: (payload: MapStatusPayload) => void): void {
    this.deps.ws.on("map", handler);
  }

  offMap(handler?: (payload: MapStatusPayload) => void): void {
    this.deps.ws.off("map", handler);
  }

  /** Map build job progress: every state change and progress tick of a build. */
  onMapJob(handler: (job: MapJob) => void): void {
    this.deps.ws.on("mapjob", handler);
  }

  offMapJob(handler?: (job: MapJob) => void): void {
    this.deps.ws.off("mapjob", handler);
  }

  onDirection(handler: (direction: Direction) => void): void {
    this.deps.ws.on("direction", handler);
  }

  offDirection(handler?: (direction: Direction) => void): void {
    this.deps.ws.off("direction", handler);
  }

  /**
   * Routes repriced without changing — sent when the weather factor moves.
   * Corrects the ETA and its breakdown on routes the client already holds,
   * without resending the routes themselves.
   */
  onEta(handler: (updates: VehicleEtaUpdate[]) => void): void {
    this.deps.ws.on("eta", handler);
  }

  offEta(handler?: (updates: VehicleEtaUpdate[]) => void): void {
    this.deps.ws.off("eta", handler);
  }

  onReset(handler: (data: ResetPayload) => void): void {
    this.deps.ws.on("reset", handler);
  }

  offReset(handler?: (data: ResetPayload) => void): void {
    this.deps.ws.off("reset", handler);
  }
}
