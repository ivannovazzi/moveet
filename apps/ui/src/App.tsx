import { useCallback, useMemo, useRef, useState } from "react";
import client from "./utils/client";
import DockView from "./Dock/Dock";
import useTracking from "./Controls/useTracking";
import LazyMap from "./Map/LazyMap";
import { useAutoDensity } from "./Map/Vehicle/densityGate";
import VisibilityRailView from "./Map/VisibilityRail";
import SearchBarView from "./SearchBar";
import ShellGrid from "./shell/ShellGrid";
import Identity from "./shell/Identity";
import ConsoleSectionsView from "./shell/Console/ConsoleSections";
import { buildDockBadges } from "./Dock/dockBadges";
import type { DockTabId } from "./Dock/dockSections";
import Region from "./shell/Region";
import LegendStackView from "./Map/LegendStack";
import ViewportSubscription, { setViewport } from "./Map/ViewportSubscription";
import Attribution from "./Map/Attribution";
import { useMapHasHeights } from "./data/mapRevision";
import FollowKeyView from "./Map/FollowKey";
import { startFollowing, stopFollowing, useFollowing } from "./components/Map/follow";
import MapInstruments from "./Map/MapInstruments";
import CreateZoneDialog from "./Map/Geofence/CreateZoneDialog";
import { useHeatzoneEditorContext } from "./data/HeatzoneEditorContext";
import { useHeatzones } from "./hooks/useHeatzones";
import { useHeatzoneAutoReveal } from "./hooks/useHeatzoneAutoReveal";
import type { Fleet, Modifiers, Position } from "./types";
import type { POI, Road } from "./types";
import { failureText } from "./utils/request";
import { isRoad } from "./utils/typeGuards";
import { useVehicles } from "./hooks/useVehicles";
import { clearHoveredVehicle, setHoveredVehicle } from "./hooks/hoveredVehicle";
import { useFleets } from "./hooks/useFleets";
import { useVehicleTypeFilter } from "./hooks/useVehicleTypeFilter";
import { useIncidents } from "./hooks/useIncidents";
import { useJobs } from "./hooks/useJobs";
import { useJobDraft } from "./hooks/useJobDraft";
import { useJobsAutoReveal } from "./hooks/useJobsAutoReveal";
import { useFaults } from "./hooks/useFaults";
import { useConditions } from "./hooks/useConditions";
import { simulatedNow } from "./lib/simulatedTime";
import { useConditionMarks } from "./hooks/useConditionMarks";
import { useStartPoints } from "./hooks/useStartPoints";
import { useMapPick, type MapPickPurpose } from "./hooks/useMapPick";
import { conditionPhase, conditionsForVehicle, isSoleVehicleCondition } from "./lib/conditions";
import { useRecording } from "./hooks/useRecording";
import { useReplay } from "./hooks/useReplay";
import { useDispatchFlow } from "./hooks/useDispatchFlow";
import { useDockNavigation, type DockNavigation } from "./hooks/useDockNavigation";
import { useEmptyInspectorClose } from "./hooks/useEmptyInspectorClose";
import { useGeofenceManager } from "./hooks/useGeofenceManager";
import { useScenarioNotices } from "./hooks/useScenarioNotices";
import {
  useInteractionMode,
  useInteractionKeyboard,
  type InteractionMode,
  type InteractionModeKind,
} from "./hooks/useInteractionMode";
import { useGuardedExit, useModeGuard } from "./hooks/useModeGuard";
import { describeMode, type ModeContext } from "./Dock/modeDescriptors";
import { ModeEntryProvider } from "./data/ModeEntryContext";
import { useSimulationConnection } from "./hooks/useSimulationConnection";
import { useMapInteractions } from "./hooks/useMapInteractions";
import ContextMenu from "./components/ContextMenu";
import MapContextMenu from "./components/MapContextMenu";
import SendAllDialog from "./components/SendAllDialog";
import ConnectionStatus from "./components/ConnectionStatus";
import { useConnectionState } from "./hooks/useConnectionState";
import { useLoadProblem } from "./hooks/useLoadProblem";
import { useStaleSince, useTrackStaleData } from "./hooks/staleData";
import { useTrackFleetState } from "./hooks/vehicleStatus";
import { useFocusReturn } from "./lib/focusReturn";
import { usePhone } from "./hooks/usePhone";
import { useAppRestart } from "./data/AppRestart";
import ErrorBoundary, { SectionErrorFallback } from "./components/ErrorBoundary";
import { useAnalytics } from "./hooks/useAnalytics";
import { useNetwork } from "./hooks/useNetwork";
import { useMapsSync } from "./Maps/mapsStore";
import { useBuildingsStatus } from "./Map/Buildings/buildingsStatus";
import { useRoads } from "./hooks/useRoads";
import { useDataReady, useOptionsContext, usePOIContext } from "./data/useData";
import CommandPaletteView, {
  buildCommands,
  loadScenarioActions,
} from "./components/CommandPalette";
import ShortcutsDialog from "./components/ShortcutsDialog";
import { useMapSwitchRequest, useResetRequest } from "./hooks/useResetRequest";
import { pauseSimulation, startSimulation } from "./lib/transport";
import { Rss, Wifi, WifiOff } from "lucide-react";
import StatusLedsView from "./Dock/StatusLeds";
import { routingLeds } from "./Dock/routingLed";
import { simulationLed } from "./Dock/simulationLed";
import { useAdapterConfig } from "./Controls/Adapter/useAdapterConfig";
import { FEED_HEALTH_TONE, feedHealth } from "./Dock/FeedsSection";
import { useWeather } from "./hooks/useWeather";
import {
  WEATHER_CONDITION_ICON,
  WEATHER_CONDITION_LABEL,
  WEATHER_UNKNOWN_ICON,
} from "./lib/weatherLabels";
import { useSessionEventCapture } from "./components/SessionEvents";
import LoadingOverlay from "./components/LoadingOverlay";
import StartHint from "./components/StartHint";
import { useVersionCheck } from "./hooks/useVersionCheck";
import { toast } from "./lib/toast";
import { Toaster as ToasterView } from "./components/ui/sonner";
import { memoProps } from "./utils/memoProps";

// App holds nearly all of the state, so it renders at least once a second while
// vehicles move. What it renders does so only when its own props changed.
const Dock = memoProps(DockView);
const MapView = memoProps(LazyMap);
const VisibilityRail = memoProps(VisibilityRailView);
const SearchBar = memoProps(SearchBarView);
const ConsoleSections = memoProps(ConsoleSectionsView);
const LegendStack = memoProps(LegendStackView);
const FollowKey = memoProps(FollowKeyView);
const CommandPalette = memoProps(CommandPaletteView);
const StatusLeds = memoProps(StatusLedsView, { arrays: true });
const Toaster = memoProps(ToasterView);

export default function App() {
  const connectionInfo = useConnectionState();

  // ─── Interaction mode ───────────────────────────────────────────
  // Single owner of "what does a map click mean right now". Dispatch and
  // geofence drawing derive their active flags from it; job placement and heat
  // zone authoring own richer state of their own, so the union *reads* them
  // (`derived`) instead of mirroring them. Either way exactly one tool has the
  // map, and all of them are refused while a replay runs.
  const replay = useReplay();
  const replayActive = replay.replayStatus.mode === "replay";

  // ─── Jobs (trip/dispatch lifecycle) ─────────────────────────────
  // `useJobs` owns the board; `useJobDraft` owns the two-click pickup/dropoff
  // placement that creates one. Split because the board is live-updating state
  // and the draft is transient modal input over the map.
  const jobs = useJobs();
  const jobDraft = useJobDraft(jobs.createJob);

  // ─── Start points + one-click map picks ─────────────────────────
  // The start-point list is a draft edited on the map and saved whole. The
  // pick is the one-click "where?" shared by start points and the vehicle
  // card's Relocate; like the job draft it is a derived mode.
  const startPoints = useStartPoints();
  const { add: addStartPoint, update: updateStartPoint, select: selectStartPoint } = startPoints;
  const moveStartPoint = useCallback(
    (key: string, position: Position) => {
      updateStartPoint(key, { position });
      selectStartPoint(key);
    },
    [updateStartPoint, selectStartPoint]
  );
  const setStartDestination = useCallback(
    (key: string, destination: Position) => {
      updateStartPoint(key, { destination });
      selectStartPoint(key);
    },
    [updateStartPoint, selectStartPoint]
  );
  const mapPick = useMapPick({
    onAddStartPoint: addStartPoint,
    onMoveStartPoint: moveStartPoint,
    onSetStartDestination: setStartDestination,
  });
  const { cancel: cancelPick, handleMapClick: handlePickClick } = mapPick;
  // One placement handler for the map: a pending pick first, then the job draft.
  const handlePlacementClick = useCallback(
    (position: Position) => handlePickClick(position) || jobDraft.handleMapClick(position),
    [handlePickClick, jobDraft.handleMapClick]
  );

  // ─── Manual heat zones ──────────────────────────────────────────
  const heatzoneEditor = useHeatzoneEditorContext();
  const heatzones = useHeatzones();

  // The selected zone's intensity feeds the mode rail's inline slider (the
  // floating HeatzoneInspector that used to own it is gone). null whenever no
  // zone is selected, which is what hides the control.
  const selectedZoneIntensity = useMemo(() => {
    const id = heatzoneEditor.selectedId;
    if (!id) return null;
    return heatzones.find((z) => z.properties.id === id)?.properties.intensity ?? null;
  }, [heatzones, heatzoneEditor.selectedId]);

  const setSelectedZoneIntensity = useCallback(
    (intensity: number) => {
      const id = heatzoneEditor.selectedId;
      if (id) heatzoneEditor.setIntensity(id, intensity);
    },
    [heatzoneEditor]
  );

  const pickKind = mapPick.purpose?.kind;
  const derivedMode = useMemo<InteractionMode | null>(() => {
    if (pickKind) return { kind: "pick-point", purpose: pickKind };
    if (jobDraft.active) return { kind: "place-job" };
    if (heatzoneEditor.mode === "draw") return { kind: "draw-heatzone" };
    if (heatzoneEditor.mode === "selected" && heatzoneEditor.selectedId) {
      return { kind: "edit-heatzone", id: heatzoneEditor.selectedId };
    }
    return null;
  }, [pickKind, jobDraft.active, heatzoneEditor.mode, heatzoneEditor.selectedId]);

  const { cancel: cancelJobDraft, start: startJobDraft } = jobDraft;
  const {
    stopDraw: stopZoneDraw,
    deselect: deselectZone,
    startDraw: startZoneDraw,
  } = heatzoneEditor;
  const exitDerivedMode = useCallback(() => {
    cancelPick();
    cancelJobDraft();
    stopZoneDraw();
    deselectZone();
  }, [cancelPick, cancelJobDraft, stopZoneDraw, deselectZone]);

  const interaction = useInteractionMode({
    replayActive,
    derived: derivedMode,
    onExitDerived: exitDerivedMode,
  });

  const dispatch = useDispatchFlow({
    active: interaction.mode.kind === "dispatch",
    onEnter: interaction.enterDispatch,
    onExit: interaction.exitToBrowse,
  });

  // Which dock panel is open. Owned here (not inside Dock) so Escape can close
  // the open drawer as the lowest-priority branch of the one keyboard
  // dispatcher, and so the command palette can open/close the same panels by
  // calling this contract rather than looking up the dock's cluster buttons by
  // aria-label and clicking them.
  const dockNavigation = useDockNavigation({ dispatching: dispatch.dispatchMode });
  useScenarioNotices(dockNavigation.open);

  const {
    vehicles,
    modifiers,
    filters,
    setVehicles,
    onSelectVehicle,
    onUnselectVehicle,
    setModifiers,
    onFilterChange,
  } = useVehicles();

  const {
    fleets,
    createFleet,
    deleteFleet,
    assignVehicle,
    unassignVehicle,
    hiddenFleetIds,
    toggleFleetVisibility,
    error: fleetsError,
  } = useFleets();
  const { hiddenVehicleTypes, toggleVehicleType } = useVehicleTypeFilter();

  const { network, loading: networkLoading } = useNetwork();
  const hasHeights = useMapHasHeights();
  const { roads, loading: roadsLoading } = useRoads();
  // The map library: switch toasts and build progress outlive the Maps panel.
  useMapsSync();
  // Read-only context view of the POIs `SearchBar` already fetches — the
  // command palette searches them without adding a second request.
  const { pois } = usePOIContext();
  // The map can't render (and the SearchBar has nothing to search) until the
  // road network + roads have loaded. Drives both the loading overlay and the
  // SearchBar's visibility.
  const mapLoading = networkLoading || roadsLoading;
  const loadProblem = useLoadProblem(mapLoading, useAppRestart());
  useTrackStaleData(
    !mapLoading &&
      (connectionInfo.state === "reconnecting" || connectionInfo.state === "disconnected")
  );
  const staleSince = useStaleSince();
  const dataReady = useDataReady();
  const incidents = useIncidents();

  useJobsAutoReveal(jobs.liveJobs.length, setModifiers);

  const recording = useRecording();
  const analytics = useAnalytics();

  // ─── Adapter feeds ──────────────────────────────────────────────
  // One poller, two readers: the Settings › Source/Sinks/Realism tabs and the
  // corner health lamps. It polls faster while one of those tabs is open (see
  // useAdapterConfig); Settings › Advanced touches nothing adapter-side.
  const adapter = useAdapterConfig(
    dockNavigation.expanded === "settings" && dockNavigation.tab !== "advanced"
  );

  // ─── Device faults ──────────────────────────────────────────────
  // Status counters are polled only while the Conditions view is open; the
  // configuration itself arrives on `faults:config` either way, so the dock
  // badge stays honest with the panel closed.
  const faults = useFaults(
    dockNavigation.expanded === "monitor" && dockNavigation.tab === "conditions"
  );
  const faultsEnabled = faults.config?.enabled ?? false;
  const toggleFaults = useCallback(
    () => void faults.configure({ enabled: !faultsEnabled }),
    [faults, faultsEnabled]
  );
  const clearFaultState = useCallback(() => void faults.reset(), [faults]);

  // ─── Conditions ─────────────────────────────────────────────────
  // The list arrives whole on the `conditions` channel, each condition with
  // the vehicles the simulator says it holds. The map's rings, the vehicle
  // card and the tab badge read that membership; none of it is recomputed here.
  const conditions = useConditions();

  // ─── Geofencing ─────────────────────────────────────────────────
  const geofences = useGeofenceManager({
    drawingActive: interaction.mode.kind === "draw-geofence",
    onEnterDrawing: interaction.enterDrawGeofence,
    onExitDrawing: interaction.exitToBrowse,
  });

  // Reveal the zone layer when the user starts drawing/selecting or seeds
  // zones, but only on those transitions so the user can still toggle it back
  // off while a zone stays selected. See useHeatzoneAutoReveal.
  useHeatzoneAutoReveal(heatzoneEditor.mode, heatzoneEditor.seedNonce, setModifiers);

  // ─── Revealing what was selected ────────────────────────────────
  // Selecting something is a request to look at it, so it opens the console on
  // the Inspect view — but only when the operator asked for it in words: from
  // the fleet list, from search, from the palette.
  //
  // A click on the *map* deliberately does not open the console. It would take
  // 420px of map away on every click, including the ones that were only meant
  // to pick a dispatch target; so a map click switches the view when the
  // console is already open and otherwise leaves the screen alone.
  const revealInspector = useCallback(() => dockNavigation.open("inspect"), [dockNavigation]);
  const revealInspectorIfOpen = useCallback(() => {
    if (dockNavigation.expanded !== null) dockNavigation.open("inspect");
  }, [dockNavigation]);
  const onSelectVehicleFromMap = useCallback(
    (id: string) => {
      onSelectVehicle(id);
      revealInspectorIfOpen();
    },
    [onSelectVehicle, revealInspectorIfOpen]
  );

  // ─── Map / context-menu interactions ────────────────────────────
  const {
    contextMenuXY,
    closeContextMenu,
    selectedItem,
    setSelectedItem,
    resetSelection,
    onMapClick,
    onVehicleClick,
    onMapContextClick,
    onContextMenuAddWaypoint,
    onCreateIncident,
    onDestinationClick,
    onPointDestinationSingleClick,
    onSendAllClick,
    confirmSendAll,
    cancelSendAll,
    sendAllCount,
    sending,
    onFindRoadClick,
  } = useMapInteractions({
    dispatch,
    vehicles,
    selectedVehicleId: filters.selected,
    onSelectVehicle: onSelectVehicleFromMap,
    onUnselectVehicle,
    createIncidentAtPosition: incidents.createAtPosition,
    onJobPlacementClick: handlePlacementClick,
  });

  // Closing Inspect goes back to where it was opened from. The vehicle list
  // sees to its own rows (see `useInspectFocus`).
  const rememberInspectOpener = useFocusReturn(dockNavigation.expanded === "inspect", {
    leaving: (active) =>
      dockNavigation.expanded === null && active.closest("[data-console]") !== null,
  });

  const onSelectVehicleFromList = useCallback(
    (id: string) => {
      rememberInspectOpener();
      onSelectVehicle(id);
      revealInspector();
    },
    [onSelectVehicle, revealInspector, rememberInspectOpener]
  );
  const unselectItem = useCallback(() => setSelectedItem(null), [setSelectedItem]);
  const onSelectItemFromList = useCallback(
    (item: Road | POI | null) => {
      if (item) rememberInspectOpener();
      setSelectedItem(item);
      if (item) revealInspector();
    },
    [setSelectedItem, revealInspector, rememberInspectOpener]
  );

  // Stable so the POI IconLayer's onClick-keyed useMemo isn't rebuilt each render
  // (which would discard deck.gl's in-flight enter/color transitions).
  const onPOIClick = useCallback(
    (poi: POI) => {
      setSelectedItem(poi);
      revealInspectorIfOpen();
    },
    [setSelectedItem, revealInspectorIfOpen]
  );

  // ─── WebSocket connection / simulation status ───────────────────
  // The global speed factor behind every ETA on screen. Lives up here with
  // the other run-health reads so the annunciator can show it.
  const weather = useWeather();

  const { connected, status } = useSimulationConnection({
    setVehicles,
    onReset: resetSelection,
  });

  const vehicleFleetMap = useMemo(() => {
    const fleetMap = new Map<string, Fleet>();
    for (const fleet of fleets) {
      for (const vid of fleet.vehicleIds) {
        fleetMap.set(vid, fleet);
      }
    }
    return fleetMap;
  }, [fleets]);

  const onChangeModifiers = useCallback(
    <T extends keyof Modifiers>(name: T) =>
      (value: Modifiers[T]) => {
        setModifiers((prev) => ({
          ...prev,
          [name]: value,
        }));
      },
    [setModifiers]
  );

  // The palette offers what is on the map, so a density view that came on by
  // itself reads as on there. The rail's key also steps back to Auto.
  const autoDensity = useAutoDensity();
  const hasBuildings = useBuildingsStatus() !== "unavailable";
  const shownModifiers = useMemo(
    () => ({ ...modifiers, showDensity: modifiers.showDensity ?? autoDensity }),
    [modifiers, autoDensity]
  );

  const conditionMarks = useConditionMarks(conditions.conditions, conditions.clock);
  useTrackFleetState(status.running, replay.replayStatus, conditionMarks);
  const activeConditionCount = useMemo(() => {
    const now = Math.max(conditions.clock, simulatedNow());
    return conditions.conditions.filter((c) => conditionPhase(c, now) === "active").length;
  }, [conditions.conditions, conditions.clock]);

  // The vehicles picked for the dispatch, for their rings on the map.
  const { dispatchMode, selectedForDispatch } = dispatch;
  const dispatchIds = useMemo(
    () => (dispatchMode ? new Set(selectedForDispatch) : undefined),
    [dispatchMode, selectedForDispatch]
  );

  // ─── Inspector selection ────────────────────────────────────────
  // Resolve the selected vehicle / POI objects from the existing selection
  // state (no new selection source) to feed the on-demand Inspector panel.
  // Copied: the objects in `vehicles` are updated in place, and everything
  // downstream of the selection is memoized on this one's identity.
  const selectedVehicle = useMemo(() => {
    const vehicle = filters.selected && vehicles.find((v) => v.id === filters.selected);
    return vehicle ? { ...vehicle } : undefined;
  }, [filters.selected, vehicles]);
  const selectedPoi = selectedItem && !isRoad(selectedItem) ? selectedItem : undefined;
  const selectedRoad = selectedItem && isRoad(selectedItem) ? selectedItem : undefined;
  useEmptyInspectorClose(filters.selected != null || selectedItem !== null, dockNavigation);

  // ─── First-run start affordance ─────────────────────────────────
  // The sim boots paused; StartHint owns its own (one-shot) visibility, this
  // only supplies the action. Options come from the shared context rather than
  // useOptions() so we don't add a second fetch/subscription for one button.
  const { options } = useOptionsContext();
  const onStartFromHint = useCallback(async () => {
    const res = await client.start(options);
    if (res?.error) {
      toast.error(failureText("Failed to start simulation: ", res));
      return;
    }
    toast.success("Simulation started");
  }, [options]);

  // ─── Session timeline ───────────────────────────────────────────
  // Retain incidents / geofence crossings / dispatches in a bounded buffer so
  // the bottom strip can mark them for the whole session, not just as they
  // happen. Capture lives here because the dispatch outcomes are App's.
  useSessionEventCapture({
    replayStatus: replay.replayStatus,
    dispatchResults: dispatch.results,
  });

  // Long-open tabs keep running the bundle they loaded with; poll for redeploys.
  useVersionCheck();

  const maxSpeedRef = useRef(60);
  useTracking(vehicles, filters.selected);

  // Destructured up here so the keyboard dispatcher and the palette both
  // depend on the stable functions rather than the per-render `dispatch` /
  // `geofences` object literals.
  const { dispatchState, handleDone, handleDispatch, handleRetryFailed } = dispatch;
  const { clearSelection: clearDispatchSelection, selectForDispatch } = dispatch;
  const assignmentCount = dispatch.assignments.length;
  const { onDrawCancel, onConfirmDraw, onUndoVertex } = geofences;

  // The dock's "Select N" key ticks every vehicle currently on screen. Read
  // through a ref so the mode descriptor does not rebuild on every position
  // tick — it feeds the guard, the keyboard and the palette, all of which want
  // stable identities.
  const visibleVehiclesRef = useRef(vehicles);
  visibleVehiclesRef.current = vehicles;
  const selectVisibleForDispatch = useCallback(() => {
    selectForDispatch(visibleVehiclesRef.current.map((v) => v.id));
  }, [selectForDispatch]);

  // ─── The active mode, described once ────────────────────────────
  // One table turns the mode union into words, tone and actions. The dock's
  // mode rail renders it, the keyboard dispatcher below runs its exit/primary,
  // and the guard reads its `dirty` — so the bar, the keyboard and the
  // confirmation can't drift apart the way the old banner, footer and
  // keyActionFor switch did.
  const successCount = dispatch.results.filter((r) => r.status === "ok").length;
  const failureCount = dispatch.results.filter((r) => r.status === "error").length;
  const stopCount = dispatch.assignments.reduce((sum, a) => sum + a.waypoints.length, 0);
  const selectedForDispatchCount = dispatch.selectedForDispatch.length;
  const modeContext = useMemo<ModeContext>(
    () => ({
      dispatch: {
        state: dispatchState,
        selectedCount: selectedForDispatchCount,
        stopCount,
        assignmentCount,
        successCount,
        failureCount,
        onExit: handleDone,
        onDispatch: () => void handleDispatch(),
        onRetryFailed: handleRetryFailed,
        onClear: clearDispatchSelection,
        onSelectVisible: selectVisibleForDispatch,
        visibleCount: vehicles.length,
      },
      geofence: {
        vertexCount: geofences.drawingVertexCount,
        onCancel: onDrawCancel,
        onConfirm: onConfirmDraw,
        onUndo: onUndoVertex,
      },
      job: { stage: jobDraft.stage, onCancel: cancelJobDraft, onBack: jobDraft.back },
      pick: {
        purpose: mapPick.purpose,
        busy: mapPick.busy,
        // Only a refusal the operator can answer with another click (400)
        // belongs on the rail; a 409 has already closed the pick.
        error:
          mapPick.relocateError?.status === 400 ? "Outside the road network: pick again" : null,
        onCancel: cancelPick,
      },
      heatzone: {
        onStopDraw: stopZoneDraw,
        onDeselect: deselectZone,
        // Only offered while a zone is selected — drawing a new one has nothing
        // to delete yet.
        onDelete: heatzoneEditor.selectedId
          ? () => void heatzoneEditor.removeSelected()
          : undefined,
        intensity: selectedZoneIntensity,
        onIntensityChange: setSelectedZoneIntensity,
      },
    }),
    [
      dispatchState,
      selectedForDispatchCount,
      stopCount,
      assignmentCount,
      successCount,
      failureCount,
      handleDone,
      handleDispatch,
      handleRetryFailed,
      clearDispatchSelection,
      selectVisibleForDispatch,
      vehicles.length,
      geofences.drawingVertexCount,
      onDrawCancel,
      onConfirmDraw,
      onUndoVertex,
      jobDraft.stage,
      jobDraft.back,
      cancelJobDraft,
      stopZoneDraw,
      deselectZone,
      heatzoneEditor,
      selectedZoneIntensity,
      setSelectedZoneIntensity,
      mapPick.purpose,
      mapPick.busy,
      mapPick.relocateError,
      cancelPick,
    ]
  );
  const modeDescriptor = useMemo(
    () => describeMode(interaction.mode, modeContext),
    [interaction.mode, modeContext]
  );

  // ─── Mode guard ─────────────────────────────────────────────────
  // Every way into a mode goes through here, so starting one never silently
  // destroys the polygon / selection / half-placed job the last one was
  // holding. The confirmation renders in the dock's centre slot.
  const guard = useModeGuard(modeDescriptor?.dirty ?? null);
  const { enterDispatch, enterDrawGeofence } = interaction;
  const { request: guardRequest } = guard;
  const run = {
    running: status.running,
    distance: analytics.summary?.totalDistanceTraveled ?? 0,
    jobs: jobs.jobs.length,
  };
  const requestReset = useResetRequest(guard, run);
  const requestMapSwitch = useMapSwitchRequest(guard, run, {
    geofences: geofences.fences.length,
    heatZones: heatzones.length,
    incidents: incidents.incidents.length,
    startPoints: Math.max(startPoints.saved.length, startPoints.draft.length),
    parking: conditions.conditions.filter((condition) => condition.park).length,
  });
  // A tool takes the place of the key that started it, so the key gets the
  // focus back when the tool is done, its naming dialog included.
  const rememberModeOpener = useFocusReturn(
    interaction.mode.kind !== "browse" || geofences.pendingPolygon !== null,
    { fallbackId: "dock-new" }
  );
  const startMode = useCallback(
    (kind: InteractionModeKind) => {
      rememberModeOpener();
      guardRequest(() => {
        if (replayActive && kind !== "browse") {
          toast.info("Map tools are unavailable during replay");
          return;
        }
        // A pending pick never survives another tool starting.
        cancelPick();
        switch (kind) {
          case "dispatch":
            enterDispatch();
            break;
          case "draw-geofence":
            enterDrawGeofence();
            break;
          case "place-job":
            startJobDraft();
            break;
          case "draw-heatzone":
            startZoneDraw();
            break;
          default:
            break;
        }
      });
    },
    [
      rememberModeOpener,
      guardRequest,
      replayActive,
      enterDispatch,
      enterDrawGeofence,
      startJobDraft,
      startZoneDraw,
      cancelPick,
    ]
  );
  // A one-click pick goes through the same guard, and leaves whatever tool
  // had the map: `exitToBrowse` cancels every derived mode (the old pick
  // included), then the new pick starts.
  const { exitToBrowse } = interaction;
  const { start: beginPick } = mapPick;
  const startPick = useCallback(
    (purpose: MapPickPurpose) => {
      guardRequest(() => {
        if (replayActive) {
          toast.info("Map tools are unavailable during replay");
          return;
        }
        exitToBrowse();
        beginPick(purpose);
      });
    },
    [guardRequest, replayActive, exitToBrowse, beginPick]
  );

  // ─── Vehicle card: conditions, park, relocate ───────────────────
  const { create: createCondition, remove: removeCondition } = conditions;
  const selectedVehicleConditions = useMemo(() => {
    if (!selectedVehicle) return [];
    return conditionsForVehicle(
      conditions.conditions,
      selectedVehicle.id,
      Math.max(conditions.clock, simulatedNow())
    );
  }, [selectedVehicle, conditions.conditions, conditions.clock]);

  const selectedId = selectedVehicle?.id;
  const selectedName = selectedVehicle?.name;

  // ─── Following the selected vehicle ─────────────────────────────
  const isFollowing = useFollowing() === selectedId && selectedId !== undefined;
  const toggleFollow = useCallback(() => {
    if (isFollowing) stopFollowing();
    else if (selectedId) startFollowing(selectedId);
  }, [isFollowing, selectedId]);
  // On a phone an open console leaves no room under the search band.
  const phone = usePhone();
  const followsInBand = phone && selectedName !== undefined;

  const parkSelected = useCallback(
    async (durationMs?: number) => {
      if (!selectedId) return;
      const name = selectedName ?? selectedId;
      const created = await createCondition({
        label: `Parked: ${name}`,
        target: { vehicleIds: [selectedId] },
        park: {},
        ...(durationMs ? { durationMs } : {}),
      });
      if (created) toast.success(`${name} parked`);
    },
    [selectedId, selectedName, createCondition]
  );
  const resumeSelected = useCallback(async () => {
    if (!selectedId) return;
    const own = selectedVehicleConditions.filter(
      (c) => c.park && isSoleVehicleCondition(c, selectedId)
    );
    const results = await Promise.all(own.map((c) => removeCondition(c.id)));
    if (results.length > 0 && results.every(Boolean)) {
      toast.success(`${selectedName ?? selectedId} resumed`);
    }
  }, [selectedId, selectedName, selectedVehicleConditions, removeCondition]);

  const inspectorTarget = useMemo(
    () => ({
      vehicle: selectedVehicle,
      poi: selectedPoi ?? undefined,
      road: selectedRoad,
      fleet: selectedVehicle ? vehicleFleetMap.get(selectedVehicle.id) : undefined,
      job: selectedVehicle ? jobs.jobByVehicleId.get(selectedVehicle.id) : undefined,
      conditions: selectedVehicle
        ? {
            vehicleId: selectedVehicle.id,
            conditions: selectedVehicleConditions,
            parked: selectedVehicleConditions.some(
              (c) =>
                c.park && conditionPhase(c, Math.max(conditions.clock, simulatedNow())) === "active"
            ),
            onJob: jobs.jobByVehicleId.has(selectedVehicle.id),
            relocating:
              mapPick.purpose?.kind === "relocate" &&
              mapPick.purpose.vehicleId === selectedVehicle.id,
            relocateError:
              mapPick.relocateError?.vehicleId === selectedVehicle.id
                ? mapPick.relocateError.message
                : null,
            onPark: (durationMs?: number) => void parkSelected(durationMs),
            onResume: () => void resumeSelected(),
            onRemove: (id: string) => void removeCondition(id),
            onRelocate: () =>
              startPick({
                kind: "relocate",
                vehicleId: selectedVehicle.id,
                vehicleName: selectedVehicle.name,
              }),
            onCancelRelocate: cancelPick,
            onDismissError: mapPick.dismissError,
          }
        : undefined,
    }),
    [
      selectedVehicle,
      selectedPoi,
      selectedRoad,
      vehicleFleetMap,
      jobs.jobByVehicleId,
      selectedVehicleConditions,
      conditions.clock,
      mapPick.purpose,
      mapPick.relocateError,
      mapPick.dismissError,
      parkSelected,
      resumeSelected,
      removeCondition,
      startPick,
      cancelPick,
    ]
  );
  const modeEntry = useMemo(
    () => ({ start: startMode, switchMap: requestMapSwitch }),
    [startMode, requestMapSwitch]
  );
  const enterDispatchGuarded = useCallback(() => startMode("dispatch"), [startMode]);
  const startGeofenceDrawingGuarded = useCallback(() => startMode("draw-geofence"), [startMode]);
  const startJobGuarded = useCallback(() => startMode("place-job"), [startMode]);

  // ─── The one keyboard dispatcher ────────────────────────────────
  // Escape priority: close the dock popover on top → exit the active mode → clear the selection (closes the
  // inspector) → close the dock panel. Enter runs the mode's primary action.
  // A bare D/J/G/H starts a mode from browse. Every other Escape listener
  // (dispatch shortcuts, the draw tool, DockPanel, Inspector, DeckGLMap) was
  // removed so one press unwinds exactly one thing.
  const exitActiveMode = useGuardedExit(modeDescriptor, guard.request);
  const dockMode = useMemo(
    () => modeDescriptor && { ...modeDescriptor, exit: exitActiveMode },
    [modeDescriptor, exitActiveMode]
  );
  const confirmActiveMode = useCallback(() => modeDescriptor?.primary?.run(), [modeDescriptor]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const showShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const togglePlay = () => {
    const { paused } = replay.replayStatus;
    if (replayActive) void (paused ? replay.resumeReplay() : replay.pauseReplay());
    else void (status.running ? pauseSimulation() : startSimulation(options));
  };
  useInteractionKeyboard(
    {
      modeKind: interaction.mode.kind,
      canConfirmMode: (modeDescriptor?.primary?.enabled ?? false) && !modeDescriptor?.busy,
      hasSelection: filters.selected != null || selectedItem !== null,
      panelOpen: dockNavigation.panelOpen,
      popoverOpen: dockNavigation.tempoOpen || dockNavigation.launcherOpen,
      // The map context menu or the CreateZoneDialog is open — those own
      // Escape/Enter themselves, so the global dispatcher stands down.
      overlayOpen:
        contextMenuXY !== null ||
        geofences.pendingPolygon !== null ||
        guard.pending !== null ||
        sendAllCount !== null ||
        shortcutsOpen,
      replaying: replayActive,
    },
    {
      onExitMode: exitActiveMode,
      onConfirmMode: confirmActiveMode,
      onClearSelection: resetSelection,
      onClosePanel: dockNavigation.dismissTop,
      // The dock's keys are off while there is no connection, and so are these.
      onStartMode: connected ? startMode : undefined,
      onPlayPause: connected ? togglePlay : undefined,
      onReset: connected ? requestReset : undefined,
      onRecord: connected
        ? () =>
            void (recording.isRecording ? recording.stopRecording() : recording.startRecording())
        : undefined,
      onShortcuts: showShortcuts,
      onToggleFollow: selectedId ? toggleFollow : undefined,
    }
  );

  // ─── Command palette (⌘K) ───────────────────────────────────────
  // Every dock action, built from the handlers already wired above. Deps are
  // the individual fields (not the `dispatch`/`recording` objects, which are
  // fresh literals each render) so this list only rebuilds when it changes.
  const hasFailedDispatches = dispatch.results.some((r) => r.status === "error");
  // The Dispatch view is there while a dispatch is, so opening it starts one.
  const paletteDock = useMemo<DockNavigation>(
    () => ({
      ...dockNavigation,
      open: (section, tab) => {
        dockNavigation.open(section, tab);
        if (tab === "dispatch") enterDispatchGuarded();
      },
    }),
    [dockNavigation, enterDispatchGuarded]
  );
  const paletteActions = useMemo(
    () =>
      buildCommands({
        dock: paletteDock,
        running: status.running,
        options,
        onReset: requestReset,
        isRecording: recording.isRecording,
        onStartRecording: recording.startRecording,
        onStopRecording: recording.stopRecording,
        replayStatus: replay.replayStatus,
        onPauseReplay: replay.pauseReplay,
        onResumeReplay: replay.resumeReplay,
        onStopReplay: replay.stopReplay,
        onSetReplaySpeed: replay.setReplaySpeed,
        modeDescriptor,
        onStartMode: startMode,
        dispatchState,
        assignmentCount,
        hasFailedDispatches,
        onDispatch: handleDispatch,
        onRetryFailedDispatches: handleRetryFailed,
        faultsArmed: faultsEnabled,
        onToggleFaults: toggleFaults,
        onClearFaultState: clearFaultState,
        onCreateRandomIncident: incidents.createRandom,
        heatzones: heatzoneEditor,
        modifiers: shownModifiers,
        hasBuildings,
        onChangeModifiers,
        follow: selectedName
          ? { name: selectedName, on: isFollowing, onToggle: toggleFollow }
          : undefined,
        onClearSelection: resetSelection,
        onShowShortcuts: showShortcuts,
      }),
    [
      paletteDock,
      status.running,
      options,
      requestReset,
      showShortcuts,
      recording.isRecording,
      recording.startRecording,
      recording.stopRecording,
      replay.replayStatus,
      replay.pauseReplay,
      replay.resumeReplay,
      replay.stopReplay,
      replay.setReplaySpeed,
      modeDescriptor,
      startMode,
      dispatchState,
      assignmentCount,
      hasFailedDispatches,
      handleDispatch,
      handleRetryFailed,
      faultsEnabled,
      toggleFaults,
      clearFaultState,
      incidents.createRandom,
      heatzoneEditor,
      shownModifiers,
      hasBuildings,
      onChangeModifiers,
      selectedName,
      isFollowing,
      toggleFollow,
      resetSelection,
    ]
  );

  const { open: openDockSection } = dockNavigation;
  const loadScenarios = useCallback(
    () => loadScenarioActions(() => openDockSection("session", "scenarios")),
    [openDockSection]
  );

  // ─── Section badges and tab selection ───────────────────────────
  // The dock's four keys and the console's tab bar are two ways into the same
  // sections, so the counts on them are built once here (see `dockBadges`)
  // rather than twice from two copies of the rules.
  const badges = useMemo(
    () =>
      buildDockBadges({
        dispatch,
        breachedJobs: jobs.counts.breached,
        openIncidents: incidents.incidents.length,
        faults,
        activeConditions: activeConditionCount,
        isRecording: recording.isRecording,
      }),
    [
      dispatch,
      jobs.counts.breached,
      incidents.incidents.length,
      faults,
      activeConditionCount,
      recording.isRecording,
    ]
  );

  // Start points show while their tab is open, while one is being placed, or
  // when the rail's Start Points key is on. Clicking one on the map selects it
  // for editing, but only in browse (a click in any other mode is the mode's).
  const startPointsTabOpen =
    dockNavigation.expanded === "session" && dockNavigation.tab === "start-points";
  const placingStartPoint = pickKind?.startsWith("start-") ?? false;
  const { open: openSection } = dockNavigation;
  const selectStartPointFromMap = useCallback(
    (key: string) => {
      selectStartPoint(key);
      openSection("session", "start-points");
    },
    [selectStartPoint, openSection]
  );
  const mapStartPoints = useMemo(
    () =>
      modifiers.showStartPoints || startPointsTabOpen || placingStartPoint
        ? {
            points: startPoints.draft,
            selectedKey: startPoints.selectedKey,
            onSelect: interaction.mode.kind === "browse" ? selectStartPointFromMap : undefined,
          }
        : undefined,
    [
      modifiers.showStartPoints,
      startPointsTabOpen,
      placingStartPoint,
      startPoints.draft,
      startPoints.selectedKey,
      interaction.mode.kind,
      selectStartPointFromMap,
    ]
  );

  // Selecting a Fleet tab is also a mode decision: Dispatch enters dispatch
  // mode (through the guard), and stepping off it leaves. A half-placed job is
  // deliberately NOT cancelled by leaving the Jobs tab — the mode rail reports
  // it and owns Escape, so it can no longer become invisible.
  const onSelectTab = useCallback(
    (next: DockTabId) => {
      if (dockNavigation.expanded === "fleet") {
        if (next === "dispatch") {
          enterDispatchGuarded();
          return;
        }
        if (dispatch.dispatchMode) handleDone();
      }
      dockNavigation.selectTab(next);
    },
    [dockNavigation, dispatch.dispatchMode, enterDispatchGuarded, handleDone]
  );

  return (
    // Panels several levels down (the heat-zone tab, the geofence tab, the job
    // board) start map modes; the provider gives them the same guarded entry
    // point the dock's launcher and the keyboard shortcuts use.
    <ModeEntryProvider value={modeEntry}>
      <div className="flex h-screen max-h-screen flex-col overflow-hidden bg-background">
        {/* While the map has not loaded, the overlay does the explaining. */}
        {!mapLoading && (
          <ConnectionStatus
            connectionInfo={connectionInfo}
            onRetry={client.retryConnection}
            staleSince={staleSince}
          />
        )}
        <div
          className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
          data-ready={dataReady ? "" : undefined}
        >
          {/* The boundaries sit inside the map's box, not around it: the map and
              the controls over it fail separately, so a broken layer leaves the
              dock and the console, and a broken panel leaves the map. */}
          {/* `map-backdrop` paints the map's ground: deck.gl clears its
                canvas transparent, so this element is what shows between the
                roads and vehicles. */}
          {/* `data-mode` paints the modal-mode vignette (see index.css): an
                inset frame in the mode's own tone, so the map itself says a
                tool has the next click - not just the dock. Browse is excluded
                by the CSS selector. */}
          <main
            className="map-backdrop relative flex min-h-0 min-w-0 flex-1"
            data-stale={staleSince !== null ? "" : undefined}
            data-mode={interaction.mode.kind}
            data-mode-tone={modeDescriptor?.tone}
          >
            <h1 className="sr-only">Moveet fleet simulator</h1>
            <LoadingOverlay
              visible={mapLoading}
              problem={loadProblem.problem}
              onRetry={loadProblem.retry}
            />
            <ErrorBoundary
              fallback={({ error, reset }) => (
                <SectionErrorFallback section="Map" error={error} onRetry={reset} />
              )}
            >
              <MapView
                network={network}
                modeKind={interaction.mode.kind}
                vehicles={vehicles}
                filters={filters}
                modifiers={modifiers}
                selectedItem={selectedItem}
                nameSelectedRoad={
                  dockNavigation.expanded === null || dockNavigation.expanded === "inspect"
                }
                onClick={onVehicleClick}
                onMapClick={onMapClick}
                onMapContextClick={onMapContextClick}
                onPOIClick={onPOIClick}
                onHoverVehicle={setHoveredVehicle}
                vehicleFleetMap={vehicleFleetMap}
                hiddenFleetIds={hiddenFleetIds}
                fleets={fleets}
                onToggleFleet={toggleFleetVisibility}
                hiddenVehicleTypes={hiddenVehicleTypes}
                dispatchState={dispatch.dispatchState}
                dispatchIds={dispatchIds}
                assignments={dispatch.assignments}
                dispatchResults={dispatch.results}
                onMoveWaypointGroup={dispatch.moveWaypointGroup}
                onRemoveWaypointGroup={dispatch.removeWaypointGroup}
                incidents={incidents.incidents}
                jobs={jobs.liveJobs}
                jobDraftPickup={jobDraft.pickup}
                jobPlacementActive={jobDraft.active}
                fences={geofences.fences}
                selectedFenceId={geofences.selectedFenceId}
                onSelectFence={geofences.onSelectFence}
                fencesSelectable={interaction.mode.kind === "browse"}
                drawingActive={geofences.drawingActive}
                onDrawComplete={geofences.onDrawComplete}
                onDrawVertexCountChange={geofences.setDrawingVertexCount}
                drawConfirmId={geofences.drawConfirmId}
                drawUndoId={geofences.drawUndoId}
                onBboxChange={setViewport}
                panLocked={heatzoneEditor.mode !== "idle"}
                pointPickActive={mapPick.active}
                conditionMarks={conditionMarks}
                replay={replay.replayStatus}
                startPoints={mapStartPoints}
              />
            </ErrorBoundary>
            <ErrorBoundary
              fallback={({ error, reset }) => (
                <SectionErrorFallback section="Map controls" error={error} onRetry={reset} />
              )}
            >
              <ShellGrid
                /* The search bar and the mode banner share the top-centre
                   track: while a mode is active the banner replaces the search
                   bar (mode clicks and search-driven selection would
                   conflict). */
                topLeft={<Identity />}
                topCenter={
                  <Region
                    open={!mapLoading && interaction.mode.kind === "browse"}
                    justify="stretch"
                  >
                    <SearchBar
                      selectedItem={selectedItem}
                      selectedVehicleName={selectedVehicle?.name}
                      sending={sending}
                      onDestinationClick={onDestinationClick}
                      onItemSelect={onSelectItemFromList}
                      onItemUnselect={unselectItem}
                      vehicles={vehicles}
                      onSelectVehicle={onSelectVehicleFromList}
                    />
                  </Region>
                }
                /* Health lamps live in the corner, away from anything pressed,
                   centred on the search band rather than hung off the top
                   edge. */
                topRight={
                  <Region
                    justify={followsInBand ? "stretch" : "end"}
                    align="center"
                    interactive={!followsInBand}
                    className={
                      followsInBand
                        ? "flex items-center justify-between gap-2 [&>*]:pointer-events-auto"
                        : undefined
                    }
                  >
                    {followsInBand && (
                      <FollowKey
                        name={selectedName ?? ""}
                        on={isFollowing}
                        onToggle={toggleFollow}
                        inBand
                      />
                    )}
                    <StatusLeds
                      leds={[
                        {
                          key: "ws",
                          // Wifi/WifiOff rather than one icon recoloured: a
                          // severed socket is the state an operator must not be
                          // able to miss, so it changes shape as well as tone.
                          icon: connected ? Wifi : WifiOff,
                          tone: connected ? "ok" : "error",
                          text: connected ? undefined : "Offline",
                          title: connected ? "Live socket connected" : "Live socket disconnected",
                        },
                        simulationLed(connected, status.running, replay.replayStatus),
                        // Next to the state of the simulation, whose fault it is.
                        ...(connected ? routingLeds(status) : []),
                        {
                          key: "feed",
                          // Rss, not Antenna: at 14px the antenna glyph's thin
                          // diagonals collapse into a scribble, and its arcs
                          // read as a second wifi lamp next to the socket one.
                          icon: Rss,
                          tone: FEED_HEALTH_TONE[feedHealth(adapter)],
                          text: ["warn", "error"].includes(FEED_HEALTH_TONE[feedHealth(adapter)])
                            ? "Adapter"
                            : undefined,
                          title: `Adapter: ${feedHealth(adapter).toLowerCase()}`,
                        },
                        {
                          key: "wx",
                          // The actual condition, not a generic cloud: weather
                          // is the one ETA input that moves under routes
                          // already assigned, so when every ETA on screen
                          // shifts at once, this lamp is the explanation — and
                          // it should say which weather did it.
                          icon: weather
                            ? WEATHER_CONDITION_ICON[weather.condition]
                            : WEATHER_UNKNOWN_ICON,
                          tone: !weather ? "idle" : weather.speedFactor < 1 ? "warn" : "ok",
                          text: weather ? WEATHER_CONDITION_LABEL[weather.condition] : undefined,
                          title: weather
                            ? `Weather: ${WEATHER_CONDITION_LABEL[weather.condition]} · ${
                                weather.speedFactor < 1
                                  ? `${Math.round((1 - weather.speedFactor) * 100)}% slower`
                                  : "no effect on speed"
                              }${weather.source === "override" ? " (manual override)" : ""}`
                            : "Weather: unknown",
                        },
                      ]}
                    />
                  </Region>
                }
                /* The left region: the instruments that stand on the floor of
                   the map, and beside them the legends, each with the full
                   height the grid leaves between the search band and the dock.
                   Click-through as a whole; the rail and the cluster take the
                   pointer back for their own boxes. */
                left={
                  <Region
                    justify="start"
                    align="stretch"
                    interactive={false}
                    // Too narrow for a column of legends and the hint side by
                    // side, the legends go back above the keys.
                    // On a phone it is as wide as the map, for the layers to
                    // open over it (see `MapInstruments`).
                    // In a low map it goes on to the credit, for the legends to lie
                    // at the foot of it.
                    className="flex gap-2 map-squat:col-[1/3] map-squat:justify-self-stretch map-narrow:flex-col map-narrow:justify-between phone:z-10 phone:col-[1/-1] phone:grid phone:grid-cols-[auto_minmax(0,1fr)] phone:grid-rows-[minmax(0,1fr)_auto] phone:justify-self-stretch"
                  >
                    <MapInstruments
                      layers={
                        /* Layer visibility and the vehicle-type filters — see
                          VisibilityRail. Between them they replaced the
                          Settings › Visibility tab and the bottom-left type
                          legend. */
                        <VisibilityRail
                          modifiers={modifiers}
                          densityAuto={autoDensity}
                          onChangeModifiers={onChangeModifiers}
                          hiddenVehicleTypes={hiddenVehicleTypes}
                          onToggleVehicleType={toggleVehicleType}
                          vehicleCount={vehicles.length}
                        />
                      }
                      legends={<LegendStack />}
                    />
                  </Region>
                }
                /* Data credit (ODbL) in the open map's bottom-right corner, in
                   the otherwise unused right track, so it clears the dock and
                   the legend column by construction. */
                right={
                  // With the keys across the whole foot of the map, the credit
                  // goes to the top.
                  <Region
                    justify="end"
                    align="end"
                    interactive={false}
                    className="map-tiny:self-start phone:self-end"
                  >
                    <Attribution heights={hasHeights} />
                  </Region>
                }
                center={
                  <Region
                    justify="center"
                    align="start"
                    interactive={false}
                    className="flex flex-col items-center gap-2"
                  >
                    <StartHint
                      running={status.running}
                      ready={!mapLoading && connected}
                      onStart={onStartFromHint}
                      // It is wider than what a small map has left between the
                      // legends and the credit. The dock has the same key.
                      className="pointer-events-auto map-squat:map-narrow:hidden phone:flex"
                    />
                    {selectedName !== undefined && !phone && (
                      <FollowKey name={selectedName} on={isFollowing} onToggle={toggleFollow} />
                    )}
                  </Region>
                }
                bottom={
                  <Dock
                    navigation={dockNavigation}
                    status={status}
                    options={options}
                    connected={connected}
                    modeDescriptor={dockMode}
                    guard={guard}
                    onStartMode={startMode}
                    isRecording={recording.isRecording}
                    onStartRecording={recording.startRecording}
                    onStopRecording={recording.stopRecording}
                    onReset={requestReset}
                    replayStatus={replay.replayStatus}
                    onPauseReplay={replay.pauseReplay}
                    onResumeReplay={replay.resumeReplay}
                    onStopReplay={replay.stopReplay}
                    onSeekReplay={replay.seekReplay}
                    onSetReplaySpeed={replay.setReplaySpeed}
                    badges={badges}
                  />
                }
              />
            </ErrorBoundary>
            <CreateZoneDialog
              polygon={geofences.pendingPolygon}
              onSubmit={geofences.onCreateZone}
              onClose={geofences.closePendingPolygon}
            />
          </main>

          {/* Everything that is read or configured rather than pointed at. It
            takes layout space beside the map instead of floating over it, which
            is what makes an overlap with anything else structurally impossible
            (see `shell/Console`). */}
          <ErrorBoundary
            fallback={({ error, reset }) => (
              <SectionErrorFallback
                section="Console"
                error={error}
                onRetry={reset}
                onClose={() => {
                  dockNavigation.close();
                  reset();
                }}
              />
            )}
          >
            <ConsoleSections
              navigation={dockNavigation}
              badges={badges}
              onSelectTab={onSelectTab}
              inspector={inspectorTarget}
              events={{
                replayStatus: replay.replayStatus,
                onSeek: replay.seekReplay,
                onSelectVehicle: onSelectVehicleFromList,
              }}
              replayStatus={replay.replayStatus}
              adapter={adapter}
              vehicles={vehicles}
              filter={filters.filter}
              onFilterChange={onFilterChange}
              selectedId={filters.selected}
              onSelectVehicle={onSelectVehicleFromList}
              onHoverVehicle={setHoveredVehicle}
              onUnhoverVehicle={clearHoveredVehicle}
              maxSpeed={maxSpeedRef.current}
              vehicleFleetMap={vehicleFleetMap}
              fleets={fleets}
              onCreateFleet={createFleet}
              onDeleteFleet={deleteFleet}
              onAssignVehicle={assignVehicle}
              onUnassignVehicle={unassignVehicle}
              fleetsError={fleetsError}
              dispatch={dispatch}
              jobs={{
                jobs: jobs.jobs,
                counts: jobs.counts,
                // Starting a placement goes through the guard like every other
                // way into a mode; cancelling and the rest are the draft's own.
                draft: { ...jobDraft, start: startJobGuarded },
                onCancelJob: jobs.cancelJob,
                onDeleteJob: jobs.deleteJob,
                onAssignJob: jobs.assignJob,
                vehicles,
                jobByVehicleId: jobs.jobByVehicleId,
                error: jobs.error,
              }}
              incidents={{
                incidents: incidents.incidents,
                createRandom: incidents.createRandom,
                remove: incidents.remove,
                onPlace: (incidentType) =>
                  startPick({
                    kind: "incident",
                    incidentType,
                    onPick: ([lat, lng]) => void incidents.createAtPosition(lat, lng, incidentType),
                  }),
                settings: incidents.settings,
                onSettingsChange: incidents.setSettings,
                error: incidents.error,
                onRetry: incidents.retry,
              }}
              faults={{
                faults,
                vehicles,
                selectedVehicleId: filters.selected,
              }}
              conditions={{
                conditions,
                vehicles,
                fleets,
                selectedVehicleId: filters.selected,
              }}
              startPoints={{
                startPoints,
                pick: { purpose: mapPick.purpose, start: startPick, cancel: cancelPick },
                vehicles,
              }}
              geofences={{
                fences: geofences.fences,
                onFenceToggle: geofences.onFenceToggle,
                onFenceDelete: geofences.onFenceDelete,
                alerts: geofences.alerts,
                drawingActive: geofences.drawingActive,
                vertexCount: geofences.drawingVertexCount,
                onStartDrawing: startGeofenceDrawingGuarded,
                onCancelDrawing: geofences.onDrawCancel,
                onConfirmDrawing: geofences.onConfirmDraw,
              }}
              heatzones={{
                hidden: !modifiers.showHeatzones,
                onShow: () => setModifiers((prev) => ({ ...prev, showHeatzones: true })),
              }}
              analytics={{
                summary: analytics.summary,
                fleetHistory: analytics.fleetHistory,
                summaryHistory: analytics.summaryHistory,
                fleets,
              }}
              recordings={{
                recordings: recording.recordings,
                adapterMissing: adapter.missing,
                replayStatus: replay.replayStatus,
                onStartReplay: replay.startReplay,
                onRefreshRecordings: recording.refreshRecordings,
                listError: recording.listError,
              }}
              advanced={{ maxSpeedRef }}
            />
          </ErrorBoundary>
        </div>
        <ViewportSubscription wholeMap={modifiers.showHeatmap} />
        {/* Keyboard-first surface over the same entities and dock actions.
          These are the very handlers the SearchBar and the fleet list use, so
          selecting from here flies the camera and opens the console's Inspect
          view exactly as picking it from a list would. */}
        <CommandPalette
          vehicles={vehicles}
          roads={roads}
          pois={pois}
          actions={paletteActions}
          loadActions={loadScenarios}
          onSelectVehicle={onSelectVehicleFromList}
          onSelectItem={onSelectItemFromList}
        />
        <ContextMenu position={contextMenuXY} onClose={closeContextMenu}>
          <MapContextMenu
            state={dispatch.dispatchState}
            onFindRoad={onFindRoadClick}
            onSendVehicle={onPointDestinationSingleClick}
            onSendAll={onSendAllClick}
            onAddWaypoint={onContextMenuAddWaypoint}
            onCreateIncident={onCreateIncident}
            incidentSettings={incidents.settings}
            onIncidentSettingsChange={incidents.setSettings}
            selectedVehicleName={selectedVehicle?.name}
            vehicleCount={vehicles.length}
            hasDispatchSelection={dispatch.selectedForDispatch.length > 0}
          />
        </ContextMenu>
        <SendAllDialog
          count={sendAllCount}
          sending={sending}
          onConfirm={confirmSendAll}
          onClose={cancelSendAll}
        />
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
        {/* Position lives in the component: one place decides where the app
            talks, so it can't drift per call site. */}
        <Toaster />
      </div>
    </ModeEntryProvider>
  );
}
