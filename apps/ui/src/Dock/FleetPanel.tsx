import { useMemo } from "react";
import { count } from "@/lib/plural";
import { cn } from "@/lib/utils";
import type { DispatchFlow } from "@/hooks/useDispatchFlow";
import type { RowFocus } from "@/hooks/useInspectFocus";
import type { Fleet, Vehicle } from "@/types";
import { useVehicleStatus, VEHICLE_STATUS_TONE, type VehicleStatus } from "@/hooks/vehicleStatus";
import Vehicles from "@/Controls/Vehicles";
import Fleets from "@/Controls/Fleets";
import JobsPanel, { type JobsPanelProps } from "@/Controls/JobsPanel";
import { SuppressPanelHeader } from "@/Controls/PanelPrimitives";
import { Hairline, PANEL_BODY_H, PanelScroll, StatusDot, mono } from "./DockPanelKit";
import type { FleetTabId } from "./dockSections";

export interface FleetPanelProps {
  /** Which of the Fleet dock's buttons is lit. */
  tab: FleetTabId;
  vehicles: Vehicle[];
  filter: string;
  onFilterChange: (value: string) => void;
  selectedId?: string;
  onSelectVehicle: (id: string) => void;
  rowFocus?: RowFocus;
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
  jobs: JobsPanelProps;
}

/**
 * Fleet counts for the panel's summary strip: total, what the vehicles are
 * doing, failed dispatches, and the live job count.
 */
function FleetSummary({
  total,
  counts,
  alert,
  jobs,
  breached,
}: {
  total: number;
  counts: Record<VehicleStatus, number>;
  alert: number;
  jobs: number;
  breached: number;
}) {
  // Moving and idle are always there, so the strip keeps its shape; while time
  // stands still, "paused" takes the place of "moving".
  const shown: VehicleStatus[] = [counts.paused > 0 ? "paused" : "moving", "idle"];
  if (counts.parked > 0) shown.push("parked");
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 whitespace-nowrap px-[15px] py-2 text-meta text-muted-foreground">
      <span>
        <span className={cn(mono, "font-semibold text-foreground")}>{total}</span>{" "}
        {total === 1 ? "vehicle" : "vehicles"}
      </span>
      {counts.unknown > 0 ? (
        <span className="flex items-center gap-1">
          <StatusDot tone="idle" />
          status unknown
        </span>
      ) : (
        shown.map((status) => (
          <span
            key={status}
            className={cn("flex items-center gap-1", status === "moving" && "text-status-ok")}
          >
            <StatusDot tone={VEHICLE_STATUS_TONE[status]} />
            <span className={cn(mono, "font-semibold", status !== "moving" && "text-foreground")}>
              {counts[status]}
            </span>{" "}
            {status}
          </span>
        ))
      )}
      {alert > 0 && (
        <span className="flex items-center gap-1 text-status-warn">
          <StatusDot tone="warn" />
          <span className={cn(mono, "font-semibold")}>{alert}</span>{" "}
          {alert === 1 ? "alert" : "alerts"}
        </span>
      )}
      {jobs > 0 && (
        <span
          className={cn(
            "flex items-center gap-1",
            breached > 0 ? "text-status-error" : "text-muted-foreground"
          )}
          title={`${count(jobs, "live job")}${breached > 0 ? `, ${breached} past SLA` : ""}`}
        >
          <span className={cn(mono, "font-semibold")}>{jobs}</span> {jobs === 1 ? "job" : "jobs"}
          {breached > 0 && (
            <>
              {" "}
              (<span className={cn(mono, "font-semibold")}>{breached}</span> late)
            </>
          )}
        </span>
      )}
    </div>
  );
}

/**
 * The one thing the dock's mode rail can't say for dispatch: why a dispatch
 * failed. Progress, counts, the primary action and the way out all live on the
 * rail.
 */
function DispatchError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="border-t border-border bg-status-error/[0.07] px-[15px] py-2 text-meta leading-tight text-status-error">
      {error}
    </div>
  );
}

/**
 * Contents of the Fleet panel — content only. The List / Groups / Dispatch /
 * Jobs switch is the Fleet dock's own row of buttons now, so this component
 * neither owns tab state nor draws a tab strip; it renders whichever leaf the
 * dock says is lit.
 */
export default function FleetPanel({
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
}: FleetPanelProps) {
  const statusOf = useVehicleStatus();
  const stats = useMemo(() => {
    const counts = { unknown: 0, parked: 0, paused: 0, moving: 0, idle: 0 };
    for (const vehicle of vehicles) counts[statusOf(vehicle)] += 1;
    return {
      total: vehicles.length,
      counts,
      alert: dispatch.results.filter((r) => r.status === "error").length,
    };
  }, [vehicles, dispatch.results, statusOf]);

  // The roster summary belongs to the views that show the roster. Over Jobs it
  // was counting one thing while the body listed another, and over Dispatch the
  // mode rail is already reporting the selection.
  const showSummary = tab === "list" || tab === "groups";

  return (
    <>
      {showSummary && (
        <>
          <FleetSummary
            total={stats.total}
            counts={stats.counts}
            alert={stats.alert}
            jobs={jobs.counts.live}
            breached={jobs.counts.breached}
          />
          <Hairline />
        </>
      )}

      {tab === "jobs" ? (
        <PanelScroll>
          <JobsPanel {...jobs} />
        </PanelScroll>
      ) : tab === "groups" ? (
        <PanelScroll>
          <SuppressPanelHeader>
            <Fleets
              fleets={fleets}
              vehicles={vehicles}
              onCreateFleet={onCreateFleet}
              onDeleteFleet={onDeleteFleet}
              onAssignVehicle={onAssignVehicle}
              onUnassignVehicle={onUnassignVehicle}
              error={fleetsError}
            />
          </SuppressPanelHeader>
        </PanelScroll>
      ) : (
        // Bounded height so the virtualized vehicle list measures a real
        // window and scrolls by itself.
        <div className={cn("flex flex-col", PANEL_BODY_H)}>
          <SuppressPanelHeader>
            <Vehicles
              filter={filter}
              onFilterChange={onFilterChange}
              vehicles={vehicles}
              selectedId={selectedId}
              onSelectVehicle={onSelectVehicle}
              rowFocus={rowFocus}
              onHoverVehicle={onHoverVehicle}
              onUnhoverVehicle={onUnhoverVehicle}
              maxSpeed={maxSpeed}
              vehicleFleetMap={vehicleFleetMap}
              dispatchState={dispatch.dispatchState}
              selectedForDispatch={dispatch.selectedForDispatch}
              onToggleVehicleForDispatch={dispatch.onToggleVehicleForDispatch}
              assignments={dispatch.assignments}
              results={dispatch.results}
              jobByVehicleId={jobs.jobByVehicleId}
            />
          </SuppressPanelHeader>
        </div>
      )}

      <DispatchError error={dispatch.error} />
    </>
  );
}
