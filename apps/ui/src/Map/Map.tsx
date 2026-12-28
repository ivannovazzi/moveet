import { lazy, Suspense, useCallback, useEffect, useMemo, type ComponentProps } from "react";
import type { PickingInfo } from "@deck.gl/core";
import type {
  DirectionResult,
  DispatchAssignment,
  Fleet,
  IncidentDTO,
  JobDTO,
  Modifiers,
  POI,
  Position,
  ReplayStatus,
  Road,
  RoadNetwork,
  Vehicle,
  VehicleType,
} from "@/types";
import { isSilentDevice, type BoundingBox, type GeoFence } from "@moveet/shared-types";
import type { Filters } from "@/hooks/useVehicles";
import { getHoveredVehicle, useHoveredVehicle } from "@/hooks/hoveredVehicle";
import { DispatchState } from "@/hooks/useDispatchState";
import type { InteractionModeKind } from "@/hooks/useInteractionMode";
import type { WaypointRef } from "@/hooks/useDispatchFlow";
import type { StartPointDraft } from "@/hooks/useStartPoints";
import type { VehicleMark } from "@/lib/conditions";
import { cursorForMode, picksVehicles, placesPointOnClick } from "./modeCursor";
import FleetLegend from "./FleetLegend";
import VehicleLegend from "./VehicleLegend";

// This whole module loads lazily, WebGL stack included (see `LazyMap`).
import { DeckGLMap } from "@/components/Map/components/DeckGLMap";
import VehiclesLayer from "./Vehicle/VehiclesLayer";
import { useAutoDensity } from "./Vehicle/densityGate";
import { isVehicleLayer } from "./Vehicle/vehicleLayers";
import Direction from "./Direction";
import RoadRenderer from "./Road";
import RoadNames from "./RoadNames/RoadNames";
import PendingDispatch from "./PendingDispatch";
import IncidentMarkers from "./IncidentMarkers";
import { isPOI, isRoad } from "@/utils/typeGuards";
import POIMarker from "./POI/POI";
import GeofenceLayer from "./Geofence/GeofenceLayer";
import GeofenceDrawTool from "./Geofence/GeofenceDrawTool";
import { ViewportBboxReporter } from "./ViewportBboxReporter";

// The two layers that show the hovered vehicle read it themselves, so that moving
// the pointer over the map re-renders them and nothing else.
function HoverDirection(props: { selected?: string }) {
  return <Direction {...props} hovered={useHoveredVehicle()} />;
}
function HoverVehiclesLayer(props: ComponentProps<typeof VehiclesLayer>) {
  return <VehiclesLayer {...props} hoveredId={useHoveredVehicle()} />;
}

// Stable fallback for optional callbacks — inline `() => {}` literals would
// hand child layers a new prop identity on every render.
const NOOP = () => {};
const isOverVehicle = () => getHoveredVehicle() !== undefined;

// deck.gl's getTooltip renders raw HTML outside the React tree — escape
// vehicle/fleet names before interpolating them into the tooltip markup.
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Marks the tooltip's line that says what a click on the vehicle does. */
const PICK_HINT = "data-pick-hint";
function pickHint(vehicleId: string, dispatchIds?: ReadonlySet<string>): string {
  return dispatchIds?.has(vehicleId) ? "Click to remove" : "Click to add";
}

const Heatmap = lazy(() => import("./Heat/Heatmap"));
const POIs = lazy(() => import("./POIs"));
const TrafficZones = lazy(() => import("./TrafficZones"));
const TrafficOverlay = lazy(() => import("./TrafficOverlay"));
const BreadcrumbLayer = lazy(() => import("./Breadcrumb/BreadcrumbLayer"));
const SpeedLimitSigns = lazy(() => import("./SpeedLimitSigns"));
// Pulls in @deck.gl/aggregation-layers — lazy so the hexagon binning code
// isn't in the main deck chunk for the (default) non-density case.
const VehicleDensityLayer = lazy(() => import("./Vehicle/VehicleDensityLayer"));
const SignalsLayer = lazy(() => import("./Signals/SignalsLayer"));
const JobsLayer = lazy(() => import("./Jobs/JobsLayer"));
const StartPointsLayer = lazy(() => import("./StartPoints/StartPointsLayer"));
const DotGridLayer = lazy(() => import("./Land/DotGridLayer"));
// Optional 3D buildings: lazy and only mounted while toggled on, so the off
// state downloads, fetches and parses nothing.
const LandLayer = lazy(() => import("./Land/LandLayer"));
const BuildingsLayer = lazy(() => import("./Buildings/BuildingsLayer"));

interface MapProps {
  network: RoadNetwork;
  /** The active interaction mode — the single source of the map cursor. */
  modeKind: InteractionModeKind;
  filters: Filters;
  vehicles: Vehicle[];
  modifiers: Modifiers;
  selectedItem: Road | POI | null;
  /** Whether a selected road carries its name; its line stays either way. */
  nameSelectedRoad?: boolean;
  onClick: (id: string) => void;
  onMapClick?: (event: React.MouseEvent, position: Position) => void;
  onMapContextClick: (evt: React.MouseEvent, position: Position) => void;
  onPOIClick: (poi: POI) => void;
  onHoverVehicle?: (id: string | undefined) => void;
  vehicleFleetMap: Map<string, Fleet>;
  hiddenFleetIds: Set<string>;
  /** The fleet roster, for the fleets legend in the legend column. */
  fleets?: Fleet[];
  /** Toggles a fleet's visibility from the fleets legend. */
  onToggleFleet?: (fleetId: string) => void;
  hiddenVehicleTypes: Set<VehicleType>;
  dispatchState?: DispatchState;
  /** The vehicles picked for the dispatch, marked on the map. */
  dispatchIds?: ReadonlySet<string>;
  assignments?: DispatchAssignment[];
  dispatchResults?: DirectionResult[];
  onMoveWaypointGroup?: (refs: WaypointRef[], newLat: number, newLng: number) => void;
  onRemoveWaypointGroup?: (refs: WaypointRef[]) => void;
  incidents?: IncidentDTO[];
  /** Live jobs, drawn as pickup/dropoff pairs behind the `showJobs` toggle. */
  jobs?: JobDTO[];
  /** Pickup of an in-progress two-click job placement. */
  jobDraftPickup?: Position | null;
  /** True while a job is being placed — shows a crosshair and the placement hint. */
  jobPlacementActive?: boolean;
  fences?: GeoFence[];
  selectedFenceId?: string;
  onSelectFence?: (id: string) => void;
  /**
   * Whether fence outlines pick clicks. Derived by App from the interaction
   * mode (browse only) so a dispatch/draw/job click is never swallowed by a
   * fence sitting under the cursor.
   */
  fencesSelectable?: boolean;
  drawingActive?: boolean;
  onDrawComplete?: (polygon: [number, number][]) => void;
  onDrawVertexCountChange?: (count: number) => void;
  drawConfirmId?: number;
  drawUndoId?: number;
  onBboxChange?: (bbox: BoundingBox | null) => void;
  /** Lock map panning (heat-zone tool engaged) so press-drags draw/edit zones. */
  panLocked?: boolean;
  /**
   * A one-click point pick is waiting (relocate, start points). Like job
   * placement, a click landing on a sprite or a POI must reach the pick.
   */
  pointPickActive?: boolean;
  /** vehicleId -> condition mark, drawn as a ring (and a "P" when parked). */
  conditionMarks?: ReadonlyMap<string, VehicleMark>;
  /** The recording being played, if any. */
  replay?: ReplayStatus;
  /** Start points to draw, or undefined to draw none. */
  startPoints?: {
    points: StartPointDraft[];
    selectedKey: string | null;
    /** Clicking a point selects it; omitted while another tool has the map. */
    onSelect?: (key: string) => void;
  };
}

export default function Map({
  network,
  modeKind,
  vehicles,
  modifiers,
  filters,
  selectedItem,
  nameSelectedRoad = true,
  onClick,
  onMapClick,
  onMapContextClick,
  onPOIClick,
  onHoverVehicle,
  vehicleFleetMap,
  hiddenFleetIds,
  fleets = [],
  onToggleFleet,
  hiddenVehicleTypes,
  dispatchState,
  dispatchIds,
  assignments = [],
  dispatchResults,
  onMoveWaypointGroup,
  onRemoveWaypointGroup,
  incidents,
  jobs = [],
  jobDraftPickup,
  jobPlacementActive = false,
  fences = [],
  selectedFenceId,
  onSelectFence,
  fencesSelectable = true,
  drawingActive = false,
  onDrawComplete,
  onDrawVertexCountChange,
  drawConfirmId,
  drawUndoId,
  onBboxChange,
  panLocked = false,
  pointPickActive = false,
  conditionMarks,
  replay,
  startPoints,
}: MapProps) {
  const autoDensity = useAutoDensity();
  // Heat already says where it is crowded. The plate does not come on over it by
  // itself, only when asked for.
  const densityMode = modifiers.showDensity ?? (modifiers.showHeatmap ? false : undefined);
  // Any one-click placement owns the next click, sprites and POIs included.
  const placing =
    jobPlacementActive || pointPickActive || placesPointOnClick(modeKind, dispatchState);
  const picking = picksVehicles(modeKind, dispatchState);
  // One cursor table, keyed by the interaction mode (see modeCursor.ts).
  const cursor = cursorForMode(modeKind, dispatchState);

  // The legend column is no longer mounted here. It is the top half of the
  // shell's left region (see `ShellGrid`), and the overlays — which have to
  // stay inside `DeckGLMap`, since that is where they register their layers —
  // find it through the module store in `LegendStack` rather than a ref
  // threaded down the whole map tree.

  // Native deck.gl tooltip for GL-picked layers (currently just vehicles —
  // POIs/incidents render their own styled HTML markers instead). Hover is
  // infrequent, so a linear scan over `vehicles` is fine — no need for a
  // memoized id index.
  const getTooltip = useCallback(
    (info: PickingInfo) => {
      if (!isVehicleLayer(info.layer?.id) || !info.object) return null;
      const vehicle = vehicles.find((v) => v.id === (info.object as { id: string }).id);
      if (!vehicle) return null;
      const fleet = vehicleFleetMap.get(vehicle.id);
      return {
        html: `<div class="rounded-md border border-border bg-card px-2.5 py-1.5 text-xs shadow-elevated">
          <div class="font-medium text-foreground">${escapeHtml(vehicle.name)}</div>
          <div class="text-muted-foreground">${escapeHtml(fleet?.name ?? vehicle.type)} · ${isSilentDevice(vehicle.faults) ? "offline" : `${Math.round(vehicle.speed)} km/h`}</div>
          ${picking ? `<div class="text-accent-ink" ${PICK_HINT}="${escapeHtml(vehicle.id)}">${pickHint(vehicle.id, dispatchIds)}</div>` : ""}
        </div>`,
        style: {
          backgroundColor: "transparent",
          border: "none",
          padding: "0",
          margin: "8px",
        },
      };
    },
    [vehicles, vehicleFleetMap, picking, dispatchIds]
  );

  // Deck.gl asks for the tooltip when the pointer moves, and a click is no move:
  // it would go on offering to add the vehicle that was just added.
  useEffect(() => {
    const hint = document.querySelector(`[${PICK_HINT}]`);
    if (hint) hint.textContent = pickHint(hint.getAttribute(PICK_HINT) ?? "", dispatchIds);
  }, [dispatchIds]);

  const clearHover = useCallback(() => onHoverVehicle?.(undefined), [onHoverVehicle]);

  // Only rebuild the HTML marker subtree when its actual inputs change, so
  // DeckGLMap doesn't receive a new htmlMarkers element on unrelated renders.
  const htmlMarkers = useMemo(
    () => (
      <>
        {selectedItem && isPOI(selectedItem) && <POIMarker poi={selectedItem} showLabel />}
        {incidents && incidents.length > 0 && <IncidentMarkers incidents={incidents} />}
      </>
    ),
    [selectedItem, incidents]
  );

  return (
    <>
      <Suspense fallback={null}>
        <DeckGLMap
          data={network}
          showRoads={modifiers.showDirections}
          onClick={onMapClick}
          onContextClick={onMapContextClick}
          cursor={cursor}
          isOverTarget={picking ? isOverVehicle : undefined}
          panLocked={panLocked}
          htmlMarkers={htmlMarkers}
          getTooltip={getTooltip}
          onPointerLeave={clearHover}
        >
          {/* Water, parks and land use, beneath the roads. */}
          <Suspense fallback={null}>
            <DotGridLayer />
            <LandLayer />
          </Suspense>
          {modifiers.showBuildings && (
            <Suspense fallback={null}>
              <BuildingsLayer />
            </Suspense>
          )}
          {modifiers.showDirections && <RoadNames network={network} />}
          {(modifiers.showSignals ?? true) && (
            <Suspense fallback={null}>
              <SignalsLayer />
            </Suspense>
          )}
          {/* POIs & speed-limit signs — GPU-rendered via IconLayer */}
          {modifiers.showPOIs && (
            <Suspense fallback={null}>
              <POIs visible={modifiers.showPOIs} onClick={onPOIClick} selectable={!placing} />
            </Suspense>
          )}
          {modifiers.showSpeedLimits && (
            <Suspense fallback={null}>
              <SpeedLimitSigns visible={modifiers.showSpeedLimits} />
            </Suspense>
          )}
          {/* Geofence zones — rendered between roads and vehicles. Fence clicks
            select/deselect only in browse mode (`fencesSelectable`, derived
            from the interaction mode) plus outside job placement, so a modal
            click always reaches the mode that asked for it. */}
          {fences.length > 0 && (
            <GeofenceLayer
              fences={fences}
              selectedFenceId={selectedFenceId}
              onSelectFence={onSelectFence}
              selectable={fencesSelectable && !placing}
            />
          )}
          {modifiers.showVehicles && (
            <VehicleLegend
              vehicles={vehicles}
              vehicleFleetMap={vehicleFleetMap}
              hiddenVehicleTypes={hiddenVehicleTypes}
            />
          )}
          {/* The three legend-producing overlays, in the order their legends
            stack in `LegendStack` (portal insertion follows tree order). Their
            draw order is unaffected — that comes from LAYER_ORDER. */}
          {(densityMode ?? autoDensity) && (
            <Suspense fallback={null}>
              <VehicleDensityLayer
                network={network}
                vehicleFleetMap={vehicleFleetMap}
                hiddenFleetIds={hiddenFleetIds}
                hiddenVehicleTypes={hiddenVehicleTypes}
                auto={modifiers.showDensity === undefined}
              />
            </Suspense>
          )}
          {modifiers.showTrafficOverlay && (
            <Suspense fallback={null}>
              <TrafficOverlay network={network} quiet={modifiers.showHeatmap} />
            </Suspense>
          )}
          {modifiers.showHeatmap && (
            <Suspense fallback={null}>
              <Heatmap
                network={network}
                vehicleFleetMap={vehicleFleetMap}
                hiddenFleetIds={hiddenFleetIds}
                hiddenVehicleTypes={hiddenVehicleTypes}
                conditionMarks={conditionMarks}
                replay={replay}
                vehiclesShown={modifiers.showVehicles}
              />
            </Suspense>
          )}
          {/* The fleets legend is the one legend that is operated, not only
            read; it stacks last and re-enables pointer events on itself. */}
          {fleets.length > 0 && onToggleFleet && (
            <FleetLegend fleets={fleets} hiddenFleetIds={hiddenFleetIds} onToggle={onToggleFleet} />
          )}
          <HoverDirection selected={filters.selected} />
          {modifiers.showBreadcrumbs && (
            <Suspense fallback={null}>
              <BreadcrumbLayer
                selectedId={filters.selected}
                showAll={true}
                vehicleFleetMap={vehicleFleetMap}
                hiddenFleetIds={hiddenFleetIds}
              />
            </Suspense>
          )}
          {modifiers.showHeatzones && (
            <Suspense fallback={null}>
              <TrafficZones visible={modifiers.showHeatzones} selectable={!placing} />
            </Suspense>
          )}
          {modifiers.showVehicles && (
            <HoverVehiclesLayer
              vehicleFleetMap={vehicleFleetMap}
              hiddenFleetIds={hiddenFleetIds}
              hiddenVehicleTypes={hiddenVehicleTypes}
              selectedId={filters.selected}
              onClick={onClick}
              onHover={onHoverVehicle}
              densityMode={densityMode}
              quiet={modifiers.showHeatmap}
              // A pickup/dropoff click that lands on a sprite must place the point,
              // not select the vehicle and silently swallow the click.
              // While a dispatch is put together a vehicle is what is clicked for.
              selectable={picking || !placing}
              conditionMarks={conditionMarks}
              dispatchIds={dispatchIds}
              seeThrough={modifiers.showBuildings}
            />
          )}
          {/* Mounted while placing too, so the first click's pickup marker shows
            even with the Jobs overlay toggled off. */}
          {(modifiers.showJobs || jobPlacementActive) && (
            <Suspense fallback={null}>
              <JobsLayer
                jobs={modifiers.showJobs ? jobs : []}
                draftPickup={jobPlacementActive ? jobDraftPickup : null}
              />
            </Suspense>
          )}
          {startPoints && (
            <Suspense fallback={null}>
              <StartPointsLayer
                points={startPoints.points}
                selectedKey={startPoints.selectedKey}
                onSelect={startPoints.onSelect}
              />
            </Suspense>
          )}
          {selectedItem && isRoad(selectedItem) && (
            <RoadRenderer road={selectedItem} named={nameSelectedRoad} />
          )}
          {assignments.length > 0 && (
            <PendingDispatch
              assignments={assignments}
              vehicles={vehicles}
              editable={dispatchState === DispatchState.ROUTE}
              results={dispatchResults}
              onMoveWaypointGroup={onMoveWaypointGroup ?? NOOP}
              onRemoveWaypointGroup={onRemoveWaypointGroup ?? NOOP}
            />
          )}
          <GeofenceDrawTool
            active={drawingActive}
            onComplete={onDrawComplete ?? NOOP}
            onVertexCountChange={onDrawVertexCountChange}
            confirmRequestId={drawConfirmId}
            undoRequestId={drawUndoId}
          />
          {onBboxChange && <ViewportBboxReporter onBboxChange={onBboxChange} />}
        </DeckGLMap>
      </Suspense>
    </>
  );
}
