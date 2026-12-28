import type { VehicleUpdate } from "../types";
import type { ConnState } from "./models";

export interface RealismGpsConfig {
  connectedSigmaM: number;
  connectedTauS: number;
  degradedSigmaM: number;
  degradedTauS: number;
}

export interface RealismConnectivityConfig {
  meanConnectedS: number;
  meanDegradedS: number;
  meanDisconnectedS: number;
  degradedFromConnectedS: number;
}

export interface RealismConfig {
  enabled: boolean;
  /** Nominal telematics reporting period (ms). */
  reportingPeriodMs: number;
  /** Std-dev of Gaussian cadence jitter (ms), clamped so intervals stay > 0. */
  jitterMs: number;
  gps: RealismGpsConfig;
  connectivity: RealismConnectivityConfig;
  /** Buffer + burst on reconnect (true) vs drop samples during outage (false). */
  storeAndForward: boolean;
  maxBufferPerDevice: number;
  /**
   * Stop emitting (and evict) a device whose true state hasn't been refreshed
   * by an ingest within this many ms — so telemetry goes quiet shortly after
   * the source (simulator) pauses/stops, instead of replaying frozen positions
   * forever. `0` disables (emit last-known indefinitely).
   */
  emitStaleAfterMs: number;
  /** Optional deterministic seed (tests / reproducible runs). */
  seed?: number;
}

export interface DeviceState {
  /** The update last ingested, before any error is added. */
  truth: VehicleUpdate;
  errEast: number;
  errNorth: number;
  conn: ConnState;
  lastStepAt: number;
  /** Wall-clock of the last ingest that refreshed this device's true state. */
  lastIngestAt: number;
  nextEmitAt: number;
  buffer: VehicleUpdate[];
}

export interface RealismStatus {
  enabled: boolean;
  devices: number;
  connected: number;
  degraded: number;
  disconnected: number;
  buffered: number;
}
