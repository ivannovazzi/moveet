// SimulationService is the singleton transport facade for the UI. The REST/WS
// surface is grouped by domain into segment classes under ./client/*; this file
// composes them and re-exposes their (constructor-bound) methods so the public
// API — names, signatures, return types, and destructure-safe binding — is
// unchanged from when everything lived in one class.
import { HttpClient } from "./httpClient";
import { WebSocketClient } from "./wsClient";
import { config as appConfig } from "./config";
import type { ClientDeps } from "./client/types";
import { ConnectionSegment } from "./client/connection";
import { SimulationSegment } from "./client/simulation";
import { FleetSegment } from "./client/fleets";
import { JobSegment } from "./client/jobs";
import { IncidentSegment } from "./client/incidents";
import { RecordingSegment } from "./client/recording";
import { TelemetrySegment } from "./client/telemetry";
import { GeofenceSegment } from "./client/geofences";
import { ScenarioSegment } from "./client/scenarios";
import { FaultSegment } from "./client/faults";
import { ConditionSegment } from "./client/conditions";

class SimulationService {
  // ─── Connection / core real-time channels ──────────────────────
  connectWebSocket: ConnectionSegment["connectWebSocket"];
  retryConnection: ConnectionSegment["retryConnection"];
  disconnect: ConnectionSegment["disconnect"];
  onConnect: ConnectionSegment["onConnect"];
  offConnect: ConnectionSegment["offConnect"];
  onDisconnect: ConnectionSegment["onDisconnect"];
  offDisconnect: ConnectionSegment["offDisconnect"];
  onConnectionStateChange: ConnectionSegment["onConnectionStateChange"];
  onVehicle: ConnectionSegment["onVehicle"];
  offVehicle: ConnectionSegment["offVehicle"];
  onStatus: ConnectionSegment["onStatus"];
  offStatus: ConnectionSegment["offStatus"];
  onOptions: ConnectionSegment["onOptions"];
  offOptions: ConnectionSegment["offOptions"];
  onHeatzones: ConnectionSegment["onHeatzones"];
  offHeatzones: ConnectionSegment["offHeatzones"];
  onMap: ConnectionSegment["onMap"];
  offMap: ConnectionSegment["offMap"];
  onMapJob: ConnectionSegment["onMapJob"];
  offMapJob: ConnectionSegment["offMapJob"];
  onDirection: ConnectionSegment["onDirection"];
  onEta: ConnectionSegment["onEta"];
  offEta: ConnectionSegment["offEta"];
  offDirection: ConnectionSegment["offDirection"];
  onReset: ConnectionSegment["onReset"];
  offReset: ConnectionSegment["offReset"];

  // ─── Simulation control + network/road/POI queries ─────────────
  start: SimulationSegment["start"];
  stop: SimulationSegment["stop"];
  reset: SimulationSegment["reset"];
  direction: SimulationSegment["direction"];
  batchDirection: SimulationSegment["batchDirection"];
  getStatus: SimulationSegment["getStatus"];
  getVehicles: SimulationSegment["getVehicles"];
  getNetwork: SimulationSegment["getNetwork"];
  getRoads: SimulationSegment["getRoads"];
  getPois: SimulationSegment["getPois"];
  findRoad: SimulationSegment["findRoad"];
  findNode: SimulationSegment["findNode"];
  getOptions: SimulationSegment["getOptions"];
  updateOptions: SimulationSegment["updateOptions"];
  getDirections: SimulationSegment["getDirections"];
  getDirection: SimulationSegment["getDirection"];
  getHeatzones: SimulationSegment["getHeatzones"];
  createHeatzone: SimulationSegment["createHeatzone"];
  updateHeatzone: SimulationSegment["updateHeatzone"];
  deleteHeatzone: SimulationSegment["deleteHeatzone"];
  clearHeatzones: SimulationSegment["clearHeatzones"];
  seedHeatzones: SimulationSegment["seedHeatzones"];
  search: SimulationSegment["search"];

  // ─── Fleets ─────────────────────────────────────────────────────
  getFleets: FleetSegment["getFleets"];
  createFleet: FleetSegment["createFleet"];
  deleteFleet: FleetSegment["deleteFleet"];
  assignVehicles: FleetSegment["assignVehicles"];
  unassignVehicles: FleetSegment["unassignVehicles"];
  onFleetCreated: FleetSegment["onFleetCreated"];
  offFleetCreated: FleetSegment["offFleetCreated"];
  onFleetDeleted: FleetSegment["onFleetDeleted"];
  offFleetDeleted: FleetSegment["offFleetDeleted"];
  onFleetAssigned: FleetSegment["onFleetAssigned"];
  offFleetAssigned: FleetSegment["offFleetAssigned"];
  onWaypointReached: FleetSegment["onWaypointReached"];
  offWaypointReached: FleetSegment["offWaypointReached"];
  onRouteCompleted: FleetSegment["onRouteCompleted"];
  offRouteCompleted: FleetSegment["offRouteCompleted"];

  // ─── Jobs ───────────────────────────────────────────────────────
  getJobs: JobSegment["getJobs"];
  getDispatch: JobSegment["getDispatch"];
  createJob: JobSegment["createJob"];
  assignJob: JobSegment["assignJob"];
  cancelJob: JobSegment["cancelJob"];
  deleteJob: JobSegment["deleteJob"];
  onJobCreated: JobSegment["onJobCreated"];
  offJobCreated: JobSegment["offJobCreated"];
  onJobUpdated: JobSegment["onJobUpdated"];
  offJobUpdated: JobSegment["offJobUpdated"];
  onJobSlaBreach: JobSegment["onJobSlaBreach"];
  offJobSlaBreach: JobSegment["offJobSlaBreach"];
  onJobDeleted: JobSegment["onJobDeleted"];
  offJobDeleted: JobSegment["offJobDeleted"];

  // ─── Device faults ──────────────────────────────────────────────
  getFaults: FaultSegment["getFaults"];
  configureFaults: FaultSegment["configureFaults"];
  getFaultStatus: FaultSegment["getFaultStatus"];
  resetFaults: FaultSegment["resetFaults"];
  setVehicleFaultProfile: FaultSegment["setVehicleFaultProfile"];
  clearVehicleFaultProfile: FaultSegment["clearVehicleFaultProfile"];
  onFaultsConfig: FaultSegment["onFaultsConfig"];
  offFaultsConfig: FaultSegment["offFaultsConfig"];

  // ─── Conditions, start points, relocation ──────────────────────
  getConditions: ConditionSegment["getConditions"];
  createCondition: ConditionSegment["createCondition"];
  removeCondition: ConditionSegment["removeCondition"];
  clearConditions: ConditionSegment["clearConditions"];
  getStartPoints: ConditionSegment["getStartPoints"];
  setStartPoints: ConditionSegment["setStartPoints"];
  relocateVehicle: ConditionSegment["relocateVehicle"];
  onConditions: ConditionSegment["onConditions"];
  offConditions: ConditionSegment["offConditions"];

  // ─── Incidents ──────────────────────────────────────────────────
  getIncidents: IncidentSegment["getIncidents"];
  createRandomIncident: IncidentSegment["createRandomIncident"];
  removeIncident: IncidentSegment["removeIncident"];
  createIncidentAtPosition: IncidentSegment["createIncidentAtPosition"];
  onIncidentCreated: IncidentSegment["onIncidentCreated"];
  offIncidentCreated: IncidentSegment["offIncidentCreated"];
  onIncidentCleared: IncidentSegment["onIncidentCleared"];
  offIncidentCleared: IncidentSegment["offIncidentCleared"];
  onVehicleRerouted: IncidentSegment["onVehicleRerouted"];
  offVehicleRerouted: IncidentSegment["offVehicleRerouted"];

  // ─── Recording / replay / historical generation ────────────────
  startRecording: RecordingSegment["startRecording"];
  stopRecording: RecordingSegment["stopRecording"];
  getRecordingStatus: RecordingSegment["getRecordingStatus"];
  getRecordings: RecordingSegment["getRecordings"];
  startReplay: RecordingSegment["startReplay"];
  pauseReplay: RecordingSegment["pauseReplay"];
  resumeReplay: RecordingSegment["resumeReplay"];
  stopReplay: RecordingSegment["stopReplay"];
  seekReplay: RecordingSegment["seekReplay"];
  setReplaySpeed: RecordingSegment["setReplaySpeed"];
  getReplayStatus: RecordingSegment["getReplayStatus"];
  onReplayStatus: RecordingSegment["onReplayStatus"];
  offReplayStatus: RecordingSegment["offReplayStatus"];
  generateRecording: RecordingSegment["generateRecording"];
  getGenerateStatus: RecordingSegment["getGenerateStatus"];
  onGenerateProgress: RecordingSegment["onGenerateProgress"];
  offGenerateProgress: RecordingSegment["offGenerateProgress"];
  onGenerateComplete: RecordingSegment["onGenerateComplete"];
  offGenerateComplete: RecordingSegment["offGenerateComplete"];
  onGenerateError: RecordingSegment["onGenerateError"];
  offGenerateError: RecordingSegment["offGenerateError"];
  onRecordingError: RecordingSegment["onRecordingError"];
  offRecordingError: RecordingSegment["offRecordingError"];

  // ─── Clock / traffic / analytics ────────────────────────────────
  getClock: TelemetrySegment["getClock"];
  setClock: TelemetrySegment["setClock"];
  onClock: TelemetrySegment["onClock"];
  offClock: TelemetrySegment["offClock"];
  getTraffic: TelemetrySegment["getTraffic"];
  onTraffic: TelemetrySegment["onTraffic"];
  offTraffic: TelemetrySegment["offTraffic"];
  getSignals: TelemetrySegment["getSignals"];
  onSignals: TelemetrySegment["onSignals"];
  offSignals: TelemetrySegment["offSignals"];
  getWeather: TelemetrySegment["getWeather"];
  onWeather: TelemetrySegment["onWeather"];
  offWeather: TelemetrySegment["offWeather"];
  onAnalytics: TelemetrySegment["onAnalytics"];
  offAnalytics: TelemetrySegment["offAnalytics"];
  getAnalyticsSummary: TelemetrySegment["getAnalyticsSummary"];
  getFleetAnalytics: TelemetrySegment["getFleetAnalytics"];
  resetAnalytics: TelemetrySegment["resetAnalytics"];

  // ─── Geofences ──────────────────────────────────────────────────
  getGeofences: GeofenceSegment["getGeofences"];
  createGeofence: GeofenceSegment["createGeofence"];
  updateGeofence: GeofenceSegment["updateGeofence"];
  deleteGeofence: GeofenceSegment["deleteGeofence"];
  toggleGeofence: GeofenceSegment["toggleGeofence"];
  onGeofenceEvent: GeofenceSegment["onGeofenceEvent"];
  offGeofenceEvent: GeofenceSegment["offGeofenceEvent"];
  onGeofences: GeofenceSegment["onGeofences"];
  offGeofences: GeofenceSegment["offGeofences"];
  subscribe: GeofenceSegment["subscribe"];

  // ─── Scenarios ──────────────────────────────────────────────────
  getScenarios: ScenarioSegment["getScenarios"];
  loadScenarioByName: ScenarioSegment["loadScenarioByName"];
  getScenarioFile: ScenarioSegment["getScenarioFile"];
  saveScenarioFile: ScenarioSegment["saveScenarioFile"];
  convertRecording: ScenarioSegment["convertRecording"];
  getScenarioRuns: ScenarioSegment["getScenarioRuns"];
  getScenarioRun: ScenarioSegment["getScenarioRun"];
  deleteScenarioRun: ScenarioSegment["deleteScenarioRun"];
  getScenarioSchema: ScenarioSegment["getScenarioSchema"];
  validateScenario: ScenarioSegment["validateScenario"];
  loadScenario: ScenarioSegment["loadScenario"];
  startScenario: ScenarioSegment["startScenario"];
  pauseScenario: ScenarioSegment["pauseScenario"];
  resumeScenario: ScenarioSegment["resumeScenario"];
  stopScenario: ScenarioSegment["stopScenario"];
  getScenarioStatus: ScenarioSegment["getScenarioStatus"];
  onScenarioEvent: ScenarioSegment["onScenarioEvent"];
  onRepeatableRun: ScenarioSegment["onRepeatableRun"];
  getStartChoices: ScenarioSegment["getStartChoices"];
  getRepeatableRun: ScenarioSegment["getRepeatableRun"];
  startRepeatableRun: ScenarioSegment["startRepeatableRun"];
  cancelRepeatableRun: ScenarioSegment["cancelRepeatableRun"];

  constructor(http: HttpClient, ws: WebSocketClient) {
    const deps: ClientDeps = { http, ws };

    const connection = new ConnectionSegment(deps);
    const simulation = new SimulationSegment(deps);
    const fleets = new FleetSegment(deps);
    const jobs = new JobSegment(deps);
    const incidents = new IncidentSegment(deps);
    const recording = new RecordingSegment(deps);
    const telemetry = new TelemetrySegment(deps);
    const geofences = new GeofenceSegment(deps);
    const scenarios = new ScenarioSegment(deps);
    const faults = new FaultSegment(deps);
    const conditions = new ConditionSegment(deps);

    // Re-expose each segment's bound methods. They are already bound in their
    // segment constructors, so assigning the references keeps them safe to
    // destructure off the singleton.
    this.connectWebSocket = connection.connectWebSocket;
    this.retryConnection = connection.retryConnection;
    this.disconnect = connection.disconnect;
    this.onConnect = connection.onConnect;
    this.offConnect = connection.offConnect;
    this.onDisconnect = connection.onDisconnect;
    this.offDisconnect = connection.offDisconnect;
    this.onConnectionStateChange = connection.onConnectionStateChange;
    this.onVehicle = connection.onVehicle;
    this.offVehicle = connection.offVehicle;
    this.onStatus = connection.onStatus;
    this.offStatus = connection.offStatus;
    this.onOptions = connection.onOptions;
    this.offOptions = connection.offOptions;
    this.onHeatzones = connection.onHeatzones;
    this.offHeatzones = connection.offHeatzones;
    this.onMap = connection.onMap;
    this.offMap = connection.offMap;
    this.onMapJob = connection.onMapJob;
    this.offMapJob = connection.offMapJob;
    this.onDirection = connection.onDirection;
    this.onEta = connection.onEta;
    this.offEta = connection.offEta;
    this.offDirection = connection.offDirection;
    this.onReset = connection.onReset;
    this.offReset = connection.offReset;

    this.start = simulation.start;
    this.stop = simulation.stop;
    this.reset = simulation.reset;
    this.direction = simulation.direction;
    this.batchDirection = simulation.batchDirection;
    this.getStatus = simulation.getStatus;
    this.getVehicles = simulation.getVehicles;
    this.getNetwork = simulation.getNetwork;
    this.getRoads = simulation.getRoads;
    this.getPois = simulation.getPois;
    this.findRoad = simulation.findRoad;
    this.findNode = simulation.findNode;
    this.getOptions = simulation.getOptions;
    this.updateOptions = simulation.updateOptions;
    this.getDirections = simulation.getDirections;
    this.getDirection = simulation.getDirection;
    this.getHeatzones = simulation.getHeatzones;
    this.createHeatzone = simulation.createHeatzone;
    this.updateHeatzone = simulation.updateHeatzone;
    this.deleteHeatzone = simulation.deleteHeatzone;
    this.clearHeatzones = simulation.clearHeatzones;
    this.seedHeatzones = simulation.seedHeatzones;
    this.search = simulation.search;

    this.getFleets = fleets.getFleets;
    this.createFleet = fleets.createFleet;
    this.deleteFleet = fleets.deleteFleet;
    this.assignVehicles = fleets.assignVehicles;
    this.unassignVehicles = fleets.unassignVehicles;
    this.onFleetCreated = fleets.onFleetCreated;
    this.offFleetCreated = fleets.offFleetCreated;
    this.onFleetDeleted = fleets.onFleetDeleted;
    this.offFleetDeleted = fleets.offFleetDeleted;
    this.onFleetAssigned = fleets.onFleetAssigned;
    this.offFleetAssigned = fleets.offFleetAssigned;
    this.onWaypointReached = fleets.onWaypointReached;
    this.offWaypointReached = fleets.offWaypointReached;
    this.onRouteCompleted = fleets.onRouteCompleted;
    this.offRouteCompleted = fleets.offRouteCompleted;

    this.getJobs = jobs.getJobs;
    this.getDispatch = jobs.getDispatch;
    this.createJob = jobs.createJob;
    this.assignJob = jobs.assignJob;
    this.cancelJob = jobs.cancelJob;
    this.deleteJob = jobs.deleteJob;
    this.onJobCreated = jobs.onJobCreated;
    this.offJobCreated = jobs.offJobCreated;
    this.onJobUpdated = jobs.onJobUpdated;
    this.offJobUpdated = jobs.offJobUpdated;
    this.onJobSlaBreach = jobs.onJobSlaBreach;
    this.offJobSlaBreach = jobs.offJobSlaBreach;
    this.onJobDeleted = jobs.onJobDeleted;
    this.offJobDeleted = jobs.offJobDeleted;

    this.getFaults = faults.getFaults;
    this.configureFaults = faults.configureFaults;
    this.getFaultStatus = faults.getFaultStatus;
    this.resetFaults = faults.resetFaults;
    this.setVehicleFaultProfile = faults.setVehicleFaultProfile;
    this.clearVehicleFaultProfile = faults.clearVehicleFaultProfile;
    this.onFaultsConfig = faults.onFaultsConfig;
    this.offFaultsConfig = faults.offFaultsConfig;

    this.getConditions = conditions.getConditions;
    this.createCondition = conditions.createCondition;
    this.removeCondition = conditions.removeCondition;
    this.clearConditions = conditions.clearConditions;
    this.getStartPoints = conditions.getStartPoints;
    this.setStartPoints = conditions.setStartPoints;
    this.relocateVehicle = conditions.relocateVehicle;
    this.onConditions = conditions.onConditions;
    this.offConditions = conditions.offConditions;

    this.getIncidents = incidents.getIncidents;
    this.createRandomIncident = incidents.createRandomIncident;
    this.removeIncident = incidents.removeIncident;
    this.createIncidentAtPosition = incidents.createIncidentAtPosition;
    this.onIncidentCreated = incidents.onIncidentCreated;
    this.offIncidentCreated = incidents.offIncidentCreated;
    this.onIncidentCleared = incidents.onIncidentCleared;
    this.offIncidentCleared = incidents.offIncidentCleared;
    this.onVehicleRerouted = incidents.onVehicleRerouted;
    this.offVehicleRerouted = incidents.offVehicleRerouted;

    this.startRecording = recording.startRecording;
    this.stopRecording = recording.stopRecording;
    this.getRecordingStatus = recording.getRecordingStatus;
    this.getRecordings = recording.getRecordings;
    this.startReplay = recording.startReplay;
    this.pauseReplay = recording.pauseReplay;
    this.resumeReplay = recording.resumeReplay;
    this.stopReplay = recording.stopReplay;
    this.seekReplay = recording.seekReplay;
    this.setReplaySpeed = recording.setReplaySpeed;
    this.getReplayStatus = recording.getReplayStatus;
    this.onReplayStatus = recording.onReplayStatus;
    this.offReplayStatus = recording.offReplayStatus;
    this.generateRecording = recording.generateRecording;
    this.getGenerateStatus = recording.getGenerateStatus;
    this.onGenerateProgress = recording.onGenerateProgress;
    this.offGenerateProgress = recording.offGenerateProgress;
    this.onGenerateComplete = recording.onGenerateComplete;
    this.offGenerateComplete = recording.offGenerateComplete;
    this.onGenerateError = recording.onGenerateError;
    this.offGenerateError = recording.offGenerateError;
    this.onRecordingError = recording.onRecordingError;
    this.offRecordingError = recording.offRecordingError;

    this.getClock = telemetry.getClock;
    this.setClock = telemetry.setClock;
    this.onClock = telemetry.onClock;
    this.offClock = telemetry.offClock;
    this.getTraffic = telemetry.getTraffic;
    this.onTraffic = telemetry.onTraffic;
    this.offTraffic = telemetry.offTraffic;
    this.getSignals = telemetry.getSignals;
    this.onSignals = telemetry.onSignals;
    this.offSignals = telemetry.offSignals;
    this.getWeather = telemetry.getWeather;
    this.onWeather = telemetry.onWeather;
    this.offWeather = telemetry.offWeather;
    this.onAnalytics = telemetry.onAnalytics;
    this.offAnalytics = telemetry.offAnalytics;
    this.getAnalyticsSummary = telemetry.getAnalyticsSummary;
    this.getFleetAnalytics = telemetry.getFleetAnalytics;
    this.resetAnalytics = telemetry.resetAnalytics;

    this.getGeofences = geofences.getGeofences;
    this.createGeofence = geofences.createGeofence;
    this.updateGeofence = geofences.updateGeofence;
    this.deleteGeofence = geofences.deleteGeofence;
    this.toggleGeofence = geofences.toggleGeofence;
    this.onGeofenceEvent = geofences.onGeofenceEvent;
    this.offGeofenceEvent = geofences.offGeofenceEvent;
    this.onGeofences = geofences.onGeofences;
    this.offGeofences = geofences.offGeofences;
    // Routes are read one by one (see `useDirections`), so their edges are
    // declined, whatever else is filtered. `useSubscribeFilter` repeats the
    // filter on every new connection.
    this.subscribe = (filter) => geofences.subscribe({ ...filter, routeEdges: false });

    this.getScenarios = scenarios.getScenarios;
    this.loadScenarioByName = scenarios.loadScenarioByName;
    this.getScenarioFile = scenarios.getScenarioFile;
    this.saveScenarioFile = scenarios.saveScenarioFile;
    this.convertRecording = scenarios.convertRecording;
    this.getScenarioRuns = scenarios.getScenarioRuns;
    this.getScenarioRun = scenarios.getScenarioRun;
    this.deleteScenarioRun = scenarios.deleteScenarioRun;
    this.getScenarioSchema = scenarios.getScenarioSchema;
    this.validateScenario = scenarios.validateScenario;
    this.loadScenario = scenarios.loadScenario;
    this.startScenario = scenarios.startScenario;
    this.pauseScenario = scenarios.pauseScenario;
    this.resumeScenario = scenarios.resumeScenario;
    this.stopScenario = scenarios.stopScenario;
    this.getScenarioStatus = scenarios.getScenarioStatus;
    this.onScenarioEvent = scenarios.onScenarioEvent;
    this.onRepeatableRun = scenarios.onRepeatableRun;
    this.getStartChoices = scenarios.getStartChoices;
    this.getRepeatableRun = scenarios.getRepeatableRun;
    this.startRepeatableRun = scenarios.startRepeatableRun;
    this.cancelRepeatableRun = scenarios.cancelRepeatableRun;
  }
}

export default new SimulationService(
  new HttpClient(appConfig.apiUrl),
  new WebSocketClient(appConfig.wsUrl, {
    autoReconnect: !import.meta.env.VITEST,
    logReconnects: !import.meta.env.VITEST,
  })
);
