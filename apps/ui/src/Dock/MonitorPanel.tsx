import type { ComponentProps } from "react";
import Incidents from "@/Controls/Incidents";
import AnalyticsPanel from "@/Controls/AnalyticsPanel";
import GeofencePanel from "@/Controls/GeofencePanel";
import HeatzonePanel from "@/Controls/HeatzonePanel";
import AlwaysOnFaults from "@/Controls/AlwaysOnFaults";
import ConditionsPanel from "@/Controls/ConditionsPanel";
import { EventsPanel } from "@/components/SessionEvents";
import { SuppressPanelHeader } from "@/Controls/PanelPrimitives";
import { PanelScroll } from "./DockPanelKit";
import type { MonitorTabId } from "./dockSections";

export interface MonitorPanelProps {
  tab: MonitorTabId;
  incidents: ComponentProps<typeof Incidents>;
  analytics: ComponentProps<typeof AnalyticsPanel>;
  geofences: ComponentProps<typeof GeofencePanel>;
  heatzones?: ComponentProps<typeof HeatzonePanel>;
  faults: ComponentProps<typeof AlwaysOnFaults>;
  /** Optional so a caller wiring only the older tabs can leave it out. */
  conditions?: ComponentProps<typeof ConditionsPanel>;
  /** What happened this session — the log that replaced the timeline strip. */
  events: ComponentProps<typeof EventsPanel>;
}

/**
 * Contents of the Monitor panel — everything here is something you *watch*:
 * live incidents, the session's event log, fleet analytics, geofences, heat
 * zones, conditions (with the always-on device faults below them). Each leaf also carries the controls that produce what it watches, because the
 * thing observed and the knob that causes it belong side by side.
 *
 * The section switch is the Monitor dock's row of buttons; this renders the lit
 * one. Leaves render their own `PanelHeader`, which `SuppressPanelHeader`
 * collapses (the dock bar already names the view) while keeping their in-body
 * controls intact.
 */
export default function MonitorPanel({
  tab,
  incidents,
  analytics,
  geofences,
  heatzones,
  faults,
  conditions,
  events,
}: MonitorPanelProps) {
  return (
    <PanelScroll>
      <SuppressPanelHeader>
        {tab === "incidents" && <Incidents {...incidents} />}
        {tab === "events" && <EventsPanel {...events} />}
        {tab === "analytics" && <AnalyticsPanel {...analytics} />}
        {tab === "geofences" && <GeofencePanel {...geofences} />}
        {tab === "heatzones" && <HeatzonePanel {...heatzones} />}
        {tab === "conditions" && (
          <>
            {conditions && <ConditionsPanel {...conditions} />}
            <AlwaysOnFaults {...faults} />
          </>
        )}
      </SuppressPanelHeader>
    </PanelScroll>
  );
}
