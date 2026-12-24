import { LocateFixed, MapPinPlus, Navigation, Send, TriangleAlert } from "lucide-react";
import { DispatchState } from "@/hooks/useDispatchState";
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { DEFAULT_INCIDENT_SETTINGS, type IncidentSettings } from "@/lib/incidents";
import type { IncidentType } from "@/types";
import { IncidentMenuItems } from "./IncidentMenuItems";

interface MapContextMenuProps {
  state: DispatchState;
  onFindRoad: () => void;
  /** Sends the selected vehicle to this point. */
  onSendVehicle: () => void;
  /** Asks to send every vehicle to this point; the caller confirms first. */
  onSendAll: () => void;
  onAddWaypoint: () => void;
  onCreateIncident?: (type: IncidentType) => void;
  incidentSettings?: IncidentSettings;
  onIncidentSettingsChange?: (settings: IncidentSettings) => void;
  /** Name of the selected vehicle, if one is selected. */
  selectedVehicleName?: string;
  vehicleCount: number;
  hasDispatchSelection: boolean;
}

/** Nearest-road is available in every dispatch state. */
function IdentifyRoadItem({ onFindRoad }: { onFindRoad: () => void }) {
  return (
    <DropdownMenuItem onSelect={onFindRoad}>
      <LocateFixed />
      Nearest road
    </DropdownMenuItem>
  );
}

export default function MapContextMenu({
  state,
  onFindRoad,
  onSendVehicle,
  onSendAll,
  onAddWaypoint,
  onCreateIncident,
  incidentSettings = DEFAULT_INCIDENT_SETTINGS,
  onIncidentSettingsChange,
  selectedVehicleName,
  vehicleCount,
  hasDispatchSelection,
}: MapContextMenuProps) {
  switch (state) {
    case DispatchState.BROWSE:
      return (
        <>
          <IdentifyRoadItem onFindRoad={onFindRoad} />
          <DropdownMenuItem disabled={!selectedVehicleName} onSelect={onSendVehicle}>
            <Navigation />
            <span className="max-w-64 truncate">
              {selectedVehicleName
                ? `Send ${selectedVehicleName} here`
                : "Select a vehicle to send it here"}
            </span>
          </DropdownMenuItem>
          {vehicleCount > 1 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onSendAll}>
                <Send />
                Send all {vehicleCount.toLocaleString("en-US")} vehicles here…
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <TriangleAlert />
              Create incident
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent>
                <IncidentMenuItems
                  settings={incidentSettings}
                  onSettingsChange={(settings) => onIncidentSettingsChange?.(settings)}
                  onCreate={(type) => onCreateIncident?.(type)}
                />
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        </>
      );

    case DispatchState.ROUTE:
      return (
        <>
          <IdentifyRoadItem onFindRoad={onFindRoad} />
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!hasDispatchSelection} onSelect={onAddWaypoint}>
            <MapPinPlus />
            Add waypoint here
          </DropdownMenuItem>
        </>
      );

    case DispatchState.SELECT:
    case DispatchState.DISPATCH:
    case DispatchState.RESULTS:
      return <IdentifyRoadItem onFindRoad={onFindRoad} />;
  }
}
