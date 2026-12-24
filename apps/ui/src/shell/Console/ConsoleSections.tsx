import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentProps,
} from "react";
import type { DockNavigation } from "@/hooks/useDockNavigation";
import { useInspectFocus } from "@/hooks/useInspectFocus";
import type { Fleet, ReplayStatus, Vehicle } from "@/types";
import type { DispatchFlow } from "@/hooks/useDispatchFlow";
import SectionTabs, { sectionTabId } from "@/Dock/SectionTabs";
import { sectionKeyId } from "@/Dock/SectionPill";
import { giveFocus } from "@/lib/focusReturn";
import type AdvancedTuningTab from "@/Dock/AdvancedTuningTab";
import {
  dockSection,
  type DockBadges,
  type DockTabId,
  type FleetTabId,
  type MonitorTabId,
  type SessionTabId,
  type SettingsTabId,
} from "@/Dock/dockSections";
import type Incidents from "@/Controls/Incidents";
import type GeofencePanel from "@/Controls/GeofencePanel";
import type AnalyticsPanel from "@/Controls/AnalyticsPanel";
import type RecordReplay from "@/Controls/RecordReplay";
import type { useAdapterConfig } from "@/Controls/Adapter/useAdapterConfig";
import { inspectorTitle } from "@/Inspector/inspectorTitle";
import { mapLoaded } from "@/Map/LazyMap";
import { preloadable } from "@/utils/preloadable";
import { whenIdle } from "@/utils/whenIdle";
import type { Fleet as FleetType, JobDTO, POI, Road } from "@/types";
import ErrorBoundary, { SectionErrorFallback } from "@/components/ErrorBoundary";
import Console from "./Console";

// Loaded after the map, before anybody asks for them: see the effect below.
const FleetPanel = preloadable(() => import("@/Dock/FleetPanel"));
const MonitorPanel = preloadable(() => import("@/Dock/MonitorPanel"));
const SessionPanel = preloadable(() => import("@/Dock/SessionPanel"));
const SettingsPanel = preloadable(() => import("@/Dock/SettingsPanel"));
const Inspector = preloadable(() => import("@/Inspector/Inspector"));
const PANELS = [FleetPanel, Inspector, MonitorPanel, SessionPanel, SettingsPanel];

/** Fetches every panel, so that opening one shows it at once. */
export async function preloadPanels(): Promise<void> {
  await Promise.all(PANELS.map((panel) => panel.preload()));
}

/** Only seen when a panel is opened before it has loaded, on a slow network. */
const PANEL_LOADING = (
  <p
    role="status"
    className="animate-fade-in-fast p-4 text-sm text-muted-foreground [animation-delay:300ms]"
  >
    Loading…
  </p>
);

/**
 * What the console is showing: one of the four sections, on the tab the
 * operator last left it on.
 *
 * The section registry (`dockSections`) is unchanged and still the single place
 * a tab is declared. What changed is where its panel appears — these are the
 * same four panel components that used to float above the dock's right wing,
 * rendered into a docked column instead. The dock's section keys still open
 * them; they now select a console tab rather than opening a surface of their
 * own (see `Console`).
 */
export interface ConsoleSectionsProps {
  navigation: DockNavigation;
  badges: DockBadges;
  /**
   * Selecting a tab. Not `navigation.selectTab` directly: some tabs are also
   * mode decisions (Fleet's Dispatch), so App wraps it.
   */
  onSelectTab: (tab: DockTabId) => void;

  // Fleet
  vehicles: Vehicle[];
  filter: string;
  onFilterChange: (value: string) => void;
  selectedId?: string;
  onSelectVehicle: (id: string) => void;
  onHoverVehicle: (id: string) => void;
  onUnhoverVehicle: () => void;
  maxSpeed: number;
  vehicleFleetMap: Map<string, Fleet>;
  fleets: Fleet[];
  onCreateFleet: (name: string) => Promise<void>;
  onDeleteFleet: (id: string) => Promise<void>;
  onAssignVehicle: (fleetId: string, vehicleIds: string[]) => Promise<void>;
  onUnassignVehicle: (fleetId: string, vehicleId: string) => Promise<void>;
  fleetsError?: string | null;
  dispatch: DispatchFlow;
  jobs: ComponentProps<typeof FleetPanel>["jobs"];

  // Monitor
  incidents: ComponentProps<typeof Incidents>;
  faults: ComponentProps<typeof MonitorPanel>["faults"];
  conditions?: ComponentProps<typeof MonitorPanel>["conditions"];
  geofences: ComponentProps<typeof GeofencePanel>;
  heatzones?: ComponentProps<typeof MonitorPanel>["heatzones"];
  analytics: ComponentProps<typeof AnalyticsPanel>;
  events: ComponentProps<typeof MonitorPanel>["events"];

  // Session / Settings
  recordings: ComponentProps<typeof RecordReplay>;
  startPoints?: ComponentProps<typeof SessionPanel>["startPoints"];
  advanced: ComponentProps<typeof AdvancedTuningTab>;
  adapter: ReturnType<typeof useAdapterConfig>;
  replayStatus: ReplayStatus;

  /**
   * What the map has selected. Its own section (see `INSPECT_SECTION`), and the
   * only one allowed to render empty — the selection can be cleared while the
   * console is open.
   */
  inspector: {
    vehicle?: Vehicle;
    poi?: POI;
    road?: Road;
    fleet?: FleetType;
    job?: JobDTO;
    conditions?: ComponentProps<typeof Inspector>["conditions"];
  };
}

function PanelBody({ render }: { render: () => React.ReactNode }) {
  return render();
}

export default function ConsoleSections({
  navigation,
  badges,
  onSelectTab,
  vehicles,
  filter,
  onFilterChange,
  selectedId,
  onSelectVehicle,
  onHoverVehicle,
  onUnhoverVehicle,
  maxSpeed,
  vehicleFleetMap,
  fleets,
  onCreateFleet,
  onDeleteFleet,
  onAssignVehicle,
  onUnassignVehicle,
  fleetsError,
  dispatch,
  jobs,
  incidents,
  faults,
  conditions,
  geofences,
  heatzones,
  analytics,
  events,
  recordings,
  startPoints,
  advanced,
  adapter,
  inspector,
}: ConsoleSectionsProps) {
  useEffect(
    // A panel that fails to load here is asked for again when it is opened.
    // The map goes first: it is on screen, the panels are not.
    () => {
      let cancel = () => {};
      let gone = false;
      void mapLoaded().then(() => {
        if (!gone) cancel = whenIdle(() => void preloadPanels().catch(() => {}));
      });
      return () => {
        gone = true;
        cancel();
      };
    },
    []
  );

  const { expanded, tab, close } = navigation;
  const rowFocus = useInspectFocus(navigation);
  const section = expanded ? dockSection(expanded) : null;

  const body = useCallback(() => {
    if (!section || !tab) return null;
    switch (section.id) {
      case "fleet":
        return (
          <FleetPanel
            tab={tab as FleetTabId}
            vehicles={vehicles}
            filter={filter}
            onFilterChange={onFilterChange}
            selectedId={selectedId}
            onSelectVehicle={onSelectVehicle}
            rowFocus={rowFocus}
            onHoverVehicle={onHoverVehicle}
            onUnhoverVehicle={onUnhoverVehicle}
            maxSpeed={maxSpeed}
            vehicleFleetMap={vehicleFleetMap}
            fleets={fleets}
            onCreateFleet={onCreateFleet}
            onDeleteFleet={onDeleteFleet}
            onAssignVehicle={onAssignVehicle}
            onUnassignVehicle={onUnassignVehicle}
            fleetsError={fleetsError}
            dispatch={dispatch}
            jobs={jobs}
          />
        );
      case "monitor":
        return (
          <MonitorPanel
            tab={tab as MonitorTabId}
            incidents={incidents}
            analytics={analytics}
            geofences={geofences}
            heatzones={heatzones}
            faults={faults}
            conditions={conditions}
            events={events}
          />
        );
      case "session":
        return (
          <SessionPanel
            tab={tab as SessionTabId}
            recordings={recordings}
            startPoints={startPoints}
          />
        );
      case "settings":
        return <SettingsPanel tab={tab as SettingsTabId} advanced={advanced} feeds={{ adapter }} />;
      case "inspect":
        return <Inspector {...inspector} />;
    }
  }, [
    section,
    tab,
    vehicles,
    filter,
    onFilterChange,
    selectedId,
    onSelectVehicle,
    rowFocus,
    onHoverVehicle,
    onUnhoverVehicle,
    maxSpeed,
    vehicleFleetMap,
    fleets,
    onCreateFleet,
    onDeleteFleet,
    onAssignVehicle,
    onUnassignVehicle,
    fleetsError,
    dispatch,
    jobs,
    incidents,
    faults,
    conditions,
    geofences,
    analytics,
    events,
    recordings,
    startPoints,
    advanced,
    adapter,
    inspector,
  ]);

  // Inspect is named after what is selected, not after itself: "Nairobi
  // Van 12" is the answer to why the view is open, and the section's own
  // label is only the fallback for an empty selection.
  const title =
    section?.id === "inspect"
      ? inspectorTitle(inspector.vehicle, inspector.poi, inspector.road)
      : (section?.label ?? "");
  const bodyKey = `${expanded ?? "none"}:${tab ?? "none"}`;
  // The view that would be named if it broke: "Incidents", or for a section
  // with one view, the section's own title.
  const viewLabel =
    (section && section.tabs.length > 1 && section.tabs.find((t) => t.id === tab)?.label) || title;

  // Closing it hands focus back to the key that opens it, instead of dropping
  // the operator at the top of the page. Read while rendering: by the time the
  // effect runs, the tab or the row that had the focus is gone.
  const lastSection = useRef(expanded);
  const closing = expanded === null && lastSection.current !== null;
  const focused = closing ? document.activeElement : null;
  const hadFocus = focused?.closest("[data-console]") != null;
  const byKeyboard = hadFocus && focused?.matches(":focus-visible") === true;
  useLayoutEffect(() => {
    const closed = expanded === null ? lastSection.current : null;
    lastSection.current = expanded;
    if (closed !== null && hadFocus) {
      giveFocus(document.getElementById(sectionKeyId(closed)), !byKeyboard);
    }
  }, [expanded, hadFocus, byKeyboard]);

  return (
    <Console
      open={section !== null && tab !== null}
      title={title}
      icon={section?.icon}
      bodyKey={bodyKey}
      tabs={
        section && tab ? (
          <SectionTabs
            section={section}
            activeTab={tab}
            badges={badges}
            onSelectTab={onSelectTab}
          />
        ) : undefined
      }
      tabId={section && tab && section.tabs.length > 1 ? sectionTabId(tab) : undefined}
      onClose={close}
    >
      {/* One boundary per view, inside the console: a panel that throws takes
          its own body down and leaves the tabs, the close button and the dock's
          keys, so there is always a way out of it. */}
      <ErrorBoundary
        resetKey={`${bodyKey}:${inspector.vehicle?.id ?? inspector.poi?.id ?? ""}`}
        fallback={({ error, reset }) => (
          <SectionErrorFallback section={viewLabel} error={error} onRetry={reset} onClose={close} />
        )}
      >
        {/* A component, not a call: the panels' own errors must be thrown under
            the boundary, and so must one from choosing the panel. */}
        <Suspense fallback={PANEL_LOADING}>
          <PanelBody render={body} />
        </Suspense>
      </ErrorBoundary>
    </Console>
  );
}
