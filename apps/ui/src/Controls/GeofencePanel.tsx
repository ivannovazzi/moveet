import { useState } from "react";
import type { GeoFence, GeoFenceEvent } from "@moveet/shared-types";
import { Button, Switch, SquaredButton } from "@/components/Inputs";
import { showOnMap } from "@/lib/mapFocus";
import { count } from "@/lib/plural";
import { formatSimulatedTime } from "@/lib/simulatedTime";
import { toLatLng } from "@/utils/coordinates";
import { cn } from "@/lib/utils";
import { MAX_GEOFENCE_ALERTS } from "@/hooks/useGeofenceManager";
import { GeofenceIcon, TrashIcon } from "@/components/Icons";
import {
  CreateButton,
  PanelBadge,
  PanelBody,
  PanelEmptyState,
  PanelHeader,
  PanelSectionLabel,
  PanelToolbar,
} from "./PanelPrimitives";
import { LRow, LList, Tag, mono, type SevTone } from "@/Dock/DockPanelKit";

interface GeofencePanelProps {
  fences: GeoFence[];
  onFenceToggle: (id: string) => void;
  onFenceDelete: (id: string) => void;
  alerts: GeoFenceEvent[];
  drawingActive: boolean;
  vertexCount: number;
  onStartDrawing: () => void;
  onCancelDrawing: () => void;
  onConfirmDrawing: () => void;
}

/**
 * The hue of a zone type, the same one the map draws it in (`GeofenceLayer`):
 * restricted is danger, the two that vehicles may enter share the "ok" hue.
 */
function typeTone(type: GeoFence["type"]): SevTone {
  return type === "restricted" ? "error" : "ok";
}

/** What the zone looks like on the map: its own colour, or its type's. */
function zoneColor({ color, type }: GeoFence): string {
  return color ?? `var(--color-status-${typeTone(type)})`;
}

const RECENT_ALERTS = 5;

export default function GeofencePanel({
  fences,
  onFenceToggle,
  onFenceDelete,
  alerts,
  drawingActive,
  vertexCount,
  onStartDrawing,
  onCancelDrawing,
  onConfirmDrawing,
}: GeofencePanelProps) {
  const canConfirm = vertexCount >= 3;
  const [allAlerts, setAllAlerts] = useState(false);
  const olderDropped = alerts.length >= MAX_GEOFENCE_ALERTS;
  const shownAlerts = allAlerts ? alerts : alerts.slice(0, RECENT_ALERTS);
  const off = fences.filter((fence) => !fence.active).length;
  const summary = drawingActive
    ? vertexCount === 0
      ? "Click on the map to add points"
      : vertexCount < 3
        ? `${count(vertexCount, "point")}, need at least 3`
        : `${vertexCount} points, ready to confirm`
    : fences.length === 0
      ? "No geofences"
      : `${count(fences.length, "geofence")}${off ? `, ${off} off` : ""}`;

  return (
    <>
      <PanelHeader
        title="Geofences"
        subtitle={
          fences.length === 0
            ? "No geofences defined. Draw one on the map."
            : `${count(fences.length, "geofence")} defined`
        }
        badge={<PanelBadge tone="active">{fences.length}</PanelBadge>}
      />

      <PanelBody className="gap-3">
        <PanelToolbar summary={summary}>
          {drawingActive ? (
            <>
              <Button onClick={onCancelDrawing} title="Cancel drawing (Esc)">
                Cancel
              </Button>
              <Button
                variant="default"
                onClick={onConfirmDrawing}
                disabled={!canConfirm}
                title="Finish drawing and name the geofence"
              >
                Confirm
              </Button>
            </>
          ) : (
            <CreateButton
              id="draw-geofence"
              onClick={onStartDrawing}
              title="Outline an area on the map"
            >
              Draw geofence
            </CreateButton>
          )}
        </PanelToolbar>

        {fences.length === 0 ? (
          <PanelEmptyState icon={<GeofenceIcon />} title="No geofences yet">
            Draw one on the map to be told when a vehicle enters or leaves it.
          </PanelEmptyState>
        ) : (
          <LList className="-mt-3">
            {fences.map((fence) => (
              <LRow
                key={fence.id}
                lead={
                  <span
                    aria-hidden="true"
                    data-testid={`swatch-${fence.id}`}
                    className={cn("size-2.5 rounded-[3px]", !fence.active && "opacity-40")}
                    style={{ backgroundColor: zoneColor(fence) }}
                  />
                }
                onSelect={() => showOnMap(...fence.polygon.map(toLatLng))}
                selectLabel={`Show ${fence.name} on the map`}
                primary={fence.name}
                badge={
                  <Tag tone={fence.color ? "idle" : typeTone(fence.type)}>
                    <span className="capitalize">{fence.type}</span>
                  </Tag>
                }
                secondary={fence.active ? "Alerts on" : "Alerts off"}
                meta={
                  <>
                    <Switch
                      isSelected={fence.active}
                      onChange={() => onFenceToggle(fence.id)}
                      aria-label={
                        fence.active ? `Deactivate ${fence.name}` : `Activate ${fence.name}`
                      }
                    />
                    <SquaredButton
                      icon={<TrashIcon />}
                      variant="ghost"
                      tone="danger"
                      aria-label={`Delete ${fence.name}`}
                      title={`Delete ${fence.name}`}
                      onClick={() => onFenceDelete(fence.id)}
                    />
                  </>
                }
              />
            ))}
          </LList>
        )}

        <div className="flex flex-col gap-1 border-t border-border-soft pt-3">
          <div className="flex min-h-6 items-center justify-between">
            <PanelSectionLabel>
              Alerts
              {alerts.length > shownAlerts.length && (
                <span className="font-normal text-muted-foreground">
                  {`, last ${shownAlerts.length} of ${olderDropped ? "the latest " : ""}${alerts.length}`}
                </span>
              )}
            </PanelSectionLabel>
            {alerts.length > RECENT_ALERTS && (
              <button
                type="button"
                aria-expanded={allAlerts}
                onClick={() => setAllAlerts((all) => !all)}
                className="rounded-md px-1 py-0.5 text-meta text-muted-foreground hover:text-foreground focus-ring"
              >
                {allAlerts ? "Show fewer" : `Show all ${alerts.length}`}
              </button>
            )}
          </div>
          {alerts.length === 0 ? (
            <span className="text-meta text-muted-foreground">No crossings yet.</span>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {shownAlerts.map((alert, i) => (
                <li
                  key={`${alert.fenceId}-${alert.vehicleId}-${alert.timestamp}-${i}`}
                  className="flex items-baseline gap-2 text-meta"
                >
                  <span className="min-w-0 flex-1 break-words text-foreground">
                    {`${alert.vehicleName} ${alert.event === "enter" ? "entered" : "left"} ${alert.fenceName}`}
                  </span>
                  <span className={cn(mono, "whitespace-nowrap text-meta text-muted-foreground")}>
                    {formatSimulatedTime(Date.parse(alert.timestamp), { seconds: true })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {allAlerts && olderDropped && (
            <span className="text-meta text-muted-foreground">
              {`Only the latest ${MAX_GEOFENCE_ALERTS} are kept.`}
            </span>
          )}
        </div>
      </PanelBody>
    </>
  );
}
