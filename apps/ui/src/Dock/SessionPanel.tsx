import type { ComponentProps } from "react";
import RecordReplay from "@/Controls/RecordReplay";
import ScenariosPanel from "@/Controls/ScenariosPanel";
import RunsPanel from "@/Controls/scenarios/RunsPanel";
import { SuppressPanelHeader } from "@/Controls/PanelPrimitives";
import MapsPanel from "@/Maps/MapsPanel";
import StartPointsPanel from "@/Controls/StartPointsPanel";
import { PanelScroll } from "./DockPanelKit";
import type { SessionTabId } from "./dockSections";

export interface SessionPanelProps {
  tab: SessionTabId;
  recordings: ComponentProps<typeof RecordReplay>;
  /** Optional so a caller wiring only the older tabs can leave it out. */
  startPoints?: ComponentProps<typeof StartPointsPanel>;
}

/**
 * Contents of the Session panel — the run itself. Recordings and scenarios
 * both *change what the simulation is doing*, so filing them under Settings
 * (next to layer visibility and physics sliders) mislabelled them as
 * preferences. The Session dock's buttons switch between them. Maps belong
 * here for the same reason: switching the road network restarts the run, and
 * so do start points: they decide where the next run's vehicles enter.
 */
export default function SessionPanel({ tab, recordings, startPoints }: SessionPanelProps) {
  return (
    // The console gives this panel its full height. A scenario with its result,
    // or two runs side by side, is longer than the kit's floating-panel cap.
    <PanelScroll className="max-h-none min-h-0 flex-1">
      <SuppressPanelHeader>
        {tab === "recordings" && <RecordReplay {...recordings} />}
        {tab === "scenarios" && (
          <ScenariosPanel pick={startPoints?.pick} vehicles={startPoints?.vehicles} />
        )}
        {tab === "runs" && <RunsPanel />}
        {tab === "maps" && <MapsPanel />}
        {tab === "start-points" && startPoints && <StartPointsPanel {...startPoints} />}
      </SuppressPanelHeader>
    </PanelScroll>
  );
}
