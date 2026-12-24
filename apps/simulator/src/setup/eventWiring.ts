import type { RoadNetwork } from "../modules/RoadNetwork";
import type { VehicleManager } from "../modules/VehicleManager";
import type { FleetManager } from "../modules/FleetManager";
import type { JobManager } from "../modules/JobManager";
import type { IncidentManager } from "../modules/IncidentManager";
import type { RecordingManager } from "../modules/RecordingManager";
import type { SimulationController } from "../modules/SimulationController";
import type { WebSocketBroadcaster } from "../modules/WebSocketBroadcaster";
import type { GeoFenceManager } from "../modules/GeoFenceManager";
import type { RepeatableRuns, ScenarioManager, ScenarioRunStore } from "../modules/scenario";
import type { StateStore } from "../modules/StateStore";
import type { GenerationManager } from "../modules/GenerationManager";
import type { WeatherManager } from "../modules/weather/WeatherManager";
import type { VehicleDTO, RecordingMetadata } from "../types";
import type {
  GeneratedRecording,
  VehicleDirection,
  Heatzone,
  IncidentDTO,
  GeoFence,
  GeoFenceEvent,
  IncidentClearedPayload,
  WaypointReachedPayload,
  RouteCompletedPayload,
  ScenarioRunError,
  ScenarioRunRecord,
  VehicleReroutedPayload,
} from "@moveet/shared-types";
import { config } from "../utils/config";
import logger from "../utils/logger";

export interface EventWiringContext {
  network: RoadNetwork;
  vehicleManager: VehicleManager;
  fleetManager: FleetManager;
  jobManager: JobManager;
  incidentManager: IncidentManager;
  recordingManager: RecordingManager;
  simulationController: SimulationController;
  broadcaster: WebSocketBroadcaster;
  geoFenceManager: GeoFenceManager;
  scenarioManager: ScenarioManager;
  /** Optional so existing wiring/tests are unaffected. */
  repeatableRuns?: RepeatableRuns;
  /** Where finished scenario runs are kept. */
  scenarioRuns?: ScenarioRunStore;
  generationManager: GenerationManager;
  /** Optional — only present when PERSISTENCE_ENABLED=true */
  stateStore?: StateStore;
  /** Optional so existing wiring/tests are unaffected; index.ts always provides it in production. */
  weatherManager?: WeatherManager;
}

/**
 * Records the discrete events a replay needs to redraw a run (routes, waypoints,
 * incidents, heat zones). Shared with the headless scenario recorder, so a
 * recording saved in CI replays like one captured live.
 */
export function wireRecordingEvents({
  network,
  vehicleManager,
  incidentManager,
  recordingManager,
}: Pick<
  EventWiringContext,
  "network" | "vehicleManager" | "incidentManager" | "recordingManager"
>): void {
  vehicleManager.on("direction", (data) => recordingManager.recordEvent("direction", data));
  vehicleManager.on("waypoint:reached", (data) => recordingManager.recordEvent("waypoint", data));
  vehicleManager.on("route:completed", (data) =>
    recordingManager.recordEvent("route:completed", data)
  );
  vehicleManager.on("vehicle:rerouted", (data) =>
    recordingManager.recordEvent("vehicle:rerouted", data)
  );
  network.on("heatzones", (data) => recordingManager.recordEvent("heatzone", data));
  incidentManager.on("incident:created", (data) =>
    recordingManager.recordEvent("incident", { action: "created", ...data })
  );
  incidentManager.on("incident:cleared", (data) =>
    recordingManager.recordEvent("incident", { action: "cleared", ...data })
  );
}

/**
 * Wire all domain events to the WebSocket broadcaster and recording manager.
 *
 * Returns cleanup intervals that callers should clear on shutdown.
 */
/** Cadence (ms) at which accumulated per-tick vehicle DTOs are flushed to the
 * recording layer as a single batched snapshot. Matches the broadcaster flush
 * cadence so recording granularity tracks the live wire feed. */
const RECORDING_BATCH_FLUSH_MS = 100;

export function wireEvents(ctx: EventWiringContext): {
  trafficBroadcastInterval: NodeJS.Timeout;
  signalBroadcastInterval: NodeJS.Timeout;
  analyticsBroadcastInterval: NodeJS.Timeout;
  recordingBatchInterval: NodeJS.Timeout;
  /** Flushes any pending recording batch immediately. Call before shutdown so
   * the final tick window is not lost. Safe to call repeatedly. */
  flushRecordingBatch: () => void;
} {
  const {
    network,
    vehicleManager,
    fleetManager,
    jobManager,
    incidentManager,
    recordingManager,
    simulationController,
    broadcaster,
    geoFenceManager,
    scenarioManager,
    scenarioRuns,
    repeatableRuns,
    generationManager,
    stateStore,
    weatherManager,
  } = ctx;

  // ─── Vehicle updates (batched by the broadcaster) ───────────────────
  // Accumulate per-tick vehicle updates and run geofence checks once per flush
  const vehicleBatch: Map<string, VehicleDTO> = new Map();

  // Recording capture is batched separately from the geofence batch: a plain
  // array (not a Map) preserves every emitted DTO in order so intermediate
  // positions within a flush window are not coalesced away (RecordingManager
  // applies its own delta dedup). captureVehicleSnapshot is called ONCE per
  // flush window instead of once per vehicle per tick (the prior behavior did
  // a synchronous fs flush path per vehicle).
  let recordingBatch: VehicleDTO[] = [];

  const flushRecordingBatch = (): void => {
    if (recordingBatch.length === 0) return;
    const batch = recordingBatch;
    recordingBatch = [];
    recordingManager.captureVehicleSnapshot(batch);
  };

  vehicleManager.on("update", (data) => {
    broadcaster.queueVehicleUpdate(data);
    recordingBatch.push(data);
    vehicleBatch.set(data.id, data);
  });
  // Every update of a tick is in: send them as one, with the time they are for.
  vehicleManager.on("step", (step) => broadcaster.flushStep(step));

  const recordingBatchInterval = setInterval(flushRecordingBatch, RECORDING_BATCH_FLUSH_MS);

  // ─── Geofence event → WS broadcaster ───────────────────────────────
  geoFenceManager.on("geofence:event", (event) => {
    broadcaster.broadcast("geofence:event", event);
  });
  // The zones themselves, so that every client lists the ones another client
  // drew and drops the ones a map switch removed.
  geoFenceManager.on("geofences", (zones: GeoFence[]) => broadcaster.broadcast("geofences", zones));

  // ─── Non-vehicle events (broadcast immediately) ─────────────────────
  network.on("heatzones", (data) => broadcaster.broadcast("heatzones", data));
  vehicleManager.on("direction", (data) => broadcaster.broadcast("direction", data));
  vehicleManager.on("waypoint:reached", (data) => broadcaster.broadcast("waypoint:reached", data));
  vehicleManager.on("route:completed", (data) => broadcaster.broadcast("route:completed", data));
  vehicleManager.on("options", (data) => broadcaster.broadcast("options", data));
  simulationController.on("updateStatus", (data) => broadcaster.broadcast("status", data));
  simulationController.on("reset", (data) => {
    // Discard the previous vehicle set so the fan-out does not retain
    // stale entries across resets (would otherwise grow unbounded).
    broadcaster.clearVehicles();
    // A reset rebuilds the vehicle roster, so every job assignment now points at
    // a vehicle that no longer exists. Clear the board rather than leave jobs
    // bound to ghosts; the UI refetches /jobs off the same `reset` frame.
    jobManager.reset();
    broadcaster.broadcast("reset", data);
  });
  simulationController.on("clock", (clockState) => {
    broadcaster.broadcast("clock", clockState);
  });
  fleetManager.on("fleet:created", (data) => broadcaster.broadcast("fleet:created", data));
  fleetManager.on("fleet:deleted", (data) => broadcaster.broadcast("fleet:deleted", data));
  fleetManager.on("fleet:assigned", (data) => broadcaster.broadcast("fleet:assigned", data));
  jobManager.on("job:created", (data) => broadcaster.broadcast("job:created", data));
  jobManager.on("job:updated", (data) => broadcaster.broadcast("job:updated", data));
  jobManager.on("job:sla-breach", (data) => broadcaster.broadcast("job:sla-breach", data));
  jobManager.on("job:deleted", (data) => broadcaster.broadcast("job:deleted", data));
  incidentManager.on("incident:created", (data) => broadcaster.broadcast("incident:created", data));
  incidentManager.on("incident:cleared", (data) => broadcaster.broadcast("incident:cleared", data));
  vehicleManager.on("vehicle:rerouted", (data) => broadcaster.broadcast("vehicle:rerouted", data));
  // Device fault config changed (a runtime edit through /faults) — push it so an
  // operator UI does not have to poll to learn which faults are armed.
  vehicleManager.faults.on("faults:config", (data) => broadcaster.broadcast("faults:config", data));
  // Condition set changed (created, removed, or expired), so an operator UI can
  // show what is in force without polling.
  vehicleManager.conditions.on("conditions", (data) => broadcaster.broadcast("conditions", data));
  // Weather changed (live poll, or a manual override set/cleared) — see
  // fleetsim-all-1ajn.5. Applying the factor to the network happens in
  // index.ts (same pattern as incidents, whose network-facing wiring also
  // lives outside eventWiring); this only broadcasts/records it, mirroring
  // "heatzones" and "incident:created" above.
  weatherManager?.on("weather:changed", (data) => broadcaster.broadcast("weather", data));
  weatherManager?.on("weather:changed", (data) => recordingManager.recordEvent("weather", data));
  // The factor feeds route pricing, so every assigned route's ETA just moved.
  // Push the corrected figures rather than re-sending the routes they belong
  // to: the routes have not changed, and re-serialising every one of them to
  // fix a number would cost orders of magnitude more bytes than the fix.
  // Ordered after the network-facing wiring in index.ts, which is what
  // reprices; the listener registered there runs first.
  weatherManager?.on("weather:changed", () => {
    const updates = vehicleManager.getEtaUpdates();
    if (updates.length > 0) broadcaster.broadcast("eta", updates);
  });

  // ─── Roads whose traffic changed + geofence checks every 2 seconds ──
  vehicleManager.roadState.activate();
  network.on("heatzones", () => vehicleManager.roadState.forgetHeatZones());
  const broadcastTraffic = () => {
    const traffic = vehicleManager.roadState.changes();
    if (traffic) broadcaster.broadcast("traffic", traffic);
  };
  // A recording does not say how its roads ran, and the live ones are not its.
  simulationController.on("replay:status", ({ mode }) => {
    vehicleManager.roadState.hide(mode === "replay");
    broadcastTraffic();
  });
  const trafficBroadcastInterval = setInterval(() => {
    broadcastTraffic();

    // Run geofence checks against the vehicles accumulated since last tick
    if (vehicleBatch.size > 0) {
      geoFenceManager.checkVehicles(Array.from(vehicleBatch.values()));
      vehicleBatch.clear();
    }
  }, 2000);

  // ─── Signals that changed colour, for clients that asked ────────────
  const shown = new Map<string, string>();
  const signalBroadcastInterval = setInterval(() => {
    const changed = vehicleManager.trafficFlow.signalChanges(shown);
    if (changed.length > 0) broadcaster.broadcast("signals", changed);
  }, 1000);

  // ─── Recording events ──────────────────────────────────────────────
  wireRecordingEvents(ctx);
  // Geofence crossings are point-in-time ticks with no live-state to fold, but
  // they are a headline feature: without them a recording loses geofencing
  // entirely and cannot be used to demo or regression-test it.
  geoFenceManager.on("geofence:event", (event: GeoFenceEvent) =>
    recordingManager.recordEvent("geofence", event as unknown as Record<string, unknown>)
  );

  // ─── Recording metadata persistence ────────────────────────────────
  if (stateStore) {
    recordingManager.on("recording:stopped", (metadata: RecordingMetadata) => {
      try {
        stateStore.insertRecording(metadata);
      } catch (err) {
        logger.error(`Failed to persist recording metadata: ${err}`);
      }
    });
  }

  // ─── Headless generation events → stateStore + WS broadcaster ──────
  generationManager.on("generate:progress", (data) => {
    broadcaster.broadcast("generate:progress", data);
  });

  generationManager.on(
    "generate:complete",
    (payload: { jobId: string; metadata: RecordingMetadata }) => {
      const { jobId, metadata } = payload;

      // Persist metadata so the generated recording appears in /recordings, and
      // build the same row shape /recordings returns for the WS payload.
      let recording: GeneratedRecording = {
        filePath: metadata.filePath,
        duration: metadata.duration,
        eventCount: metadata.eventCount,
        fileSize: metadata.fileSize,
        vehicleCount: metadata.vehicleCount,
        startTime: metadata.startTime,
      };

      if (stateStore) {
        try {
          stateStore.insertRecording(metadata);
          const row = stateStore.getRecordingByPath(metadata.filePath);
          if (row) {
            recording = {
              id: row.id,
              filePath: row.file_path,
              duration: row.duration,
              eventCount: row.event_count,
              fileSize: row.file_size,
              vehicleCount: row.vehicle_count,
              startTime: row.start_time,
              createdAt: row.created_at,
            };
          }
        } catch (err) {
          logger.error(`Failed to persist generated recording metadata: ${err}`);
        }
      }

      broadcaster.broadcast("generate:complete", { jobId, recording });
    }
  );

  generationManager.on("generate:error", (data) => {
    broadcaster.broadcast("generate:error", data);
  });

  // ─── Replay events → WS broadcaster ────────────────────────────────
  simulationController.on("replayVehicle", (data) => {
    const payload = data as { vehicles?: VehicleDTO[] };
    if (payload.vehicles && Array.isArray(payload.vehicles)) {
      broadcaster.broadcast("vehicles", payload.vehicles);
    }
  });
  // Replay events carry recording-sourced data typed as `unknown` on the
  // controller; cast to the contract type for the matching channel.
  simulationController.on("replayDirection", (data) =>
    broadcaster.broadcast("direction", data as VehicleDirection)
  );
  simulationController.on("replayIncident:created", (data) =>
    broadcaster.broadcast("incident:created", data as IncidentDTO)
  );
  simulationController.on("replayIncident:cleared", (data) =>
    broadcaster.broadcast("incident:cleared", data as IncidentClearedPayload)
  );
  simulationController.on("replayHeatzones", (data) =>
    broadcaster.broadcast("heatzones", data as Heatzone[])
  );
  simulationController.on("replayWaypoint:reached", (data) =>
    broadcaster.broadcast("waypoint:reached", data as WaypointReachedPayload)
  );
  simulationController.on("replayRoute:completed", (data) =>
    broadcaster.broadcast("route:completed", data as RouteCompletedPayload)
  );
  simulationController.on("replayVehicle:rerouted", (data) =>
    broadcaster.broadcast("vehicle:rerouted", data as VehicleReroutedPayload)
  );
  simulationController.on("replayGeofence:event", (data) =>
    broadcaster.broadcast("geofence:event", data as GeoFenceEvent)
  );
  simulationController.on("replay:status", (data) => broadcaster.broadcast("replay:status", data));

  // ─── Scenario run history ─────────────────────────────────────────
  const saveRun = (run: ScenarioRunRecord) => {
    try {
      scenarioRuns?.save(run);
    } catch (err) {
      logger.error(`Failed to store scenario run ${run.id}: ${err}`);
    }
  };
  scenarioManager.on("scenario:run", saveRun);
  repeatableRuns?.on("run", saveRun);
  repeatableRuns?.on("status", (data) => broadcaster.broadcast("scenario:repeatable", data));

  // ─── Scenario events → WS broadcaster ─────────────────────────────
  scenarioManager.on("scenario:started", (data) => broadcaster.broadcast("scenario:started", data));
  scenarioManager.on("scenario:event", (data) => broadcaster.broadcast("scenario:event", data));
  scenarioManager.on(
    "scenario:event-error",
    ({ action, ...data }: ScenarioRunError & { index: number }) =>
      broadcaster.broadcast("scenario:event-error", { ...data, action: { type: action } })
  );
  scenarioManager.on("scenario:paused", (data) => broadcaster.broadcast("scenario:paused", data));
  scenarioManager.on("scenario:resumed", (data) => broadcaster.broadcast("scenario:resumed", data));
  scenarioManager.on("scenario:completed", (data) =>
    broadcaster.broadcast("scenario:completed", data)
  );
  scenarioManager.on("scenario:stopped", (data) => broadcaster.broadcast("scenario:stopped", data));

  // ─── Analytics snapshot broadcast ─────────────────────────────────
  // Validated/defaulted via the zod envSchema (config.analyticsInterval).
  const analyticsIntervalMs = config.analyticsInterval;

  const analyticsBroadcastInterval = setInterval(() => {
    const snapshot = vehicleManager.analytics.getSnapshot();
    const timestamp = Date.now();

    // Broadcast to connected WebSocket clients
    if (broadcaster.clientCount > 0) {
      broadcaster.broadcast("analytics", {
        ...snapshot,
        timestamp,
      });
    }

    // Persist analytics snapshot to SQLite history
    if (stateStore) {
      stateStore.insertAnalytics({ ...snapshot, timestamp });
    }
  }, analyticsIntervalMs);

  // ─── Heat-zone intensity follows the simulated clock ────────────────
  // Cadence is the clock's own "hour:changed" event, i.e. once per SIMULATED
  // hour — not a wall-clock timer and not the game tick. At the default 1x
  // speed multiplier that is one recompute an hour; at 60x, one a minute. The
  // recompute is O(zones) (<= HEAT_ZONE_DEFAULTS.MAX_TOTAL = 100) and only
  // emits "heatzones" when an intensity actually moved, so an hour boundary
  // that stays inside the same demand range costs nothing on the wire.
  // Off by default (HEATZONE_TIME_SCALING) so existing deployments are unchanged.
  //
  // Wired LAST on purpose: it emits "heatzones" synchronously while seeding the
  // current hour, so every subscriber above (broadcaster AND the recording
  // layer) must already be attached.
  if (config.heatZoneTimeScaling) {
    const clock = vehicleManager.clock;
    if (clock) {
      const rescaleHeatZones = (hour: number): void => {
        // Sample the LIVE traffic profile rather than a cached copy, so a
        // runtime profile change moves congestion and heat zones together.
        network.applyHeatZoneTimeOfDay(hour, vehicleManager.getTrafficProfile());
      };
      clock.on("hour:changed", rescaleHeatZones);
      // Seed the current hour immediately, otherwise zones would stay at their
      // unscaled intensity until the first hour boundary is crossed.
      rescaleHeatZones(clock.getHour());
    } else {
      logger.warn("HEATZONE_TIME_SCALING is on but no simulation clock is available; skipping.");
    }
  }

  return {
    trafficBroadcastInterval,
    signalBroadcastInterval,
    analyticsBroadcastInterval,
    recordingBatchInterval,
    flushRecordingBatch,
  };
}
