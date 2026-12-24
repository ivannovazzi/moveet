import type { RoadNetwork } from "../modules/RoadNetwork";
import type { VehicleManager } from "../modules/VehicleManager";
import type { FleetManager } from "../modules/FleetManager";
import type { JobManager } from "../modules/JobManager";
import type { IncidentManager } from "../modules/IncidentManager";
import type { RecordingManager } from "../modules/RecordingManager";
import type { SimulationController } from "../modules/SimulationController";
import type { RepeatableRuns, ScenarioManager, ScenarioRunStore } from "../modules/scenario";
import type { StateStore } from "../modules/StateStore";
import type { GenerationManager } from "../modules/GenerationManager";
import type { WeatherManager } from "../modules/weather/WeatherManager";

/**
 * Shared context passed to each route module.
 * Contains references to all domain managers needed by routes.
 */
export interface RouteContext {
  network: RoadNetwork;
  vehicleManager: VehicleManager;
  fleetManager: FleetManager;
  jobManager: JobManager;
  incidentManager: IncidentManager;
  recordingManager: RecordingManager;
  simulationController: SimulationController;
  scenarioManager: ScenarioManager;
  /** Runs scenarios from a seed, away from the live simulation. */
  repeatableRuns?: RepeatableRuns;
  /** Finished scenario runs; in memory when persistence is off. */
  scenarioRuns?: ScenarioRunStore;
  /** Owns the async headless-generation job. */
  generationManager: GenerationManager;
  /** Optional — only present when PERSISTENCE_ENABLED=true */
  stateStore?: StateStore;
  /** Always present — see `routes/weather.ts`. Only its live poll is gated by WEATHER_ENABLED. */
  weatherManager: WeatherManager;
}
