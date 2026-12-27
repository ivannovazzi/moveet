// ─── Re-exports from shared types ───────────────────────────────────
// These re-exports ensure all existing imports continue to work.
export type {
  Position,
  VehicleType,
  VehicleDTO,
  Fleet,
  TimeOfDay,
  ClockState,
  SimulationStatus,
  StartOptions,
  Node,
  Edge,
  Route,
  Waypoint,
  DirectionResult,
  POI,
  IncidentType,
  IncidentDTO,
  JobDTO,
  JobStatus,
  JobStop,
  JobAssignmentStrategy,
  CreateJobRequest,
  DeviceFaultKind,
  DeviceFaultInfo,
  DeviceFaultProfile,
  DeviceFaultConfig,
  DeviceFaultStatus,
  DeviceFaultState,
  RecordingMetadata,
  RecordingStatus,
  ReplayStatus,
  // Moved from this file into shared-types (single cross-service source of truth).
  Heatzone,
  VehicleDirection,
  VehicleEtaUpdate,
  TrafficChanges,
  TrafficSnapshot,
  WeatherDTO,
  WeatherCondition,
  EtaBreakdown,
  RecordingFile,
  ScenarioEventPayload,
  // Shared REST response/request DTOs.
  DirectionResponse,
  GenerateRecordingRequest,
  GenerateAcceptedResponse,
  GenerateStatus,
  ScenarioAssertionResult,
  ScenarioAssertionState,
  ScenarioDocument,
  ScenarioDocumentEvent,
  ScenarioFile,
  ScenarioIssue,
  RepeatableRunOptions,
  RepeatableRunStatus,
  ScenarioRunList,
  ScenarioRunSetup,
  ScenarioRunStrategy,
  ScenarioStartChoices,
  ScenarioStartOptions,
  ScenarioRunRecord,
  ScenarioRunResult,
  ScenarioRunSummary,
  ScenarioValidation,
  ScenarioVerdict,
  ScenarioLoadResponse,
  ScenarioStatus,
} from "@moveet/shared-types";

// `RoadNetwork` is the UI's name for the shared `RoadNetworkResponse` shape.
export type { RoadNetworkResponse as RoadNetwork } from "@moveet/shared-types";

// ─── UI-specific types ──────────────────────────────────────────────

import type { Position, VehicleDTO, Waypoint } from "@moveet/shared-types";

export interface ApiResponse<T> {
  data: T | undefined;
  error?: string;
  /**
   * HTTP status of a rejected request. Absent on success and on a network
   * failure (no response at all). Lets a caller tell "refused, try elsewhere"
   * (400) from "refused, fix something first" (409) without parsing the text.
   */
  status?: number;
  /** A change nobody answered for in time. It may have been made: `error` says so. */
  unconfirmed?: boolean;
}

export type LatLng = {
  lat: number;
  lng: number;
};

export interface Modifiers {
  showDirections: boolean;
  showHeatzones: boolean;
  showHeatmap: boolean;
  showVehicles: boolean;
  showPOIs: boolean;
  showTrafficOverlay: boolean;
  showBreadcrumbs: boolean;
  showSpeedLimits: boolean;
  /**
   * Aggregated (hexagon) density view for high vehicle counts. Absent means
   * Auto: the map turns it on by itself where vehicles pile up on screen (see
   * `densityGate`).
   */
  showDensity?: boolean;
  /** Traffic signals: live traffic lights, and markers from further out when seen from above. On unless switched off: absent reads as on. */
  showSignals?: boolean;
  /**
   * Pickup/dropoff markers and their link line for live jobs. Optional so
   * existing default-modifier objects stay valid; absent reads as off.
   */
  showJobs?: boolean;
  /**
   * Optional 3D buildings from OSM footprints, at street zoom. Optional so
   * existing default-modifier objects stay valid; absent reads as off.
   */
  showBuildings?: boolean;
  /**
   * Configured start points (spread, heading, destination). Optional so
   * existing default-modifier objects stay valid; absent reads as off. They
   * also show while Session › Start points is open or one is being placed.
   */
  showStartPoints?: boolean;
}

interface VehicleUIFlags {
  visible: boolean;
  selected: boolean;
  hovered: boolean;
}

export type Vehicle = VehicleDTO & VehicleUIFlags;

export interface Road {
  name: string;
  nodeIds: Set<string>;
  streets: Position[][];
}

export interface DispatchAssignment {
  vehicleId: string;
  vehicleName: string;
  waypoints: Waypoint[];
}
