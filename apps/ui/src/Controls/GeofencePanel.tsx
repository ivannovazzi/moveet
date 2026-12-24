import { useState } from "react";
import type { GeoFence, GeoFenceEvent } from "@moveet/shared-types";
import { Switch, SquaredButton } from "@/components/Inputs";
import { showOnMap } from "@/lib/mapFocus";
import { count } from "@/lib/plural";
import { formatSimulatedTime } from "@/lib/simulatedTime";
import { toLatLng } from "@/utils/coordinates";
import { cn } from "@/lib/utils";
import { GeofenceIcon } from "@/components/Icons";
import { PanelBadge, PanelBody, PanelEmptyState, PanelHeader } from "./PanelPrimitives";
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
  const shownAlerts = allAlerts ? alerts : alerts.slice(0, RECENT_ALERTS);

  return (
    <>
      <PanelHeader
        title="Geofences"
        subtitle={
          fences.length === 0
            ? "No zones defined. Draw a zone on the map."
            : `${count(fences.length, "zone")} defined`
        }
        badge={<PanelBadge tone="active">{fences.length}</PanelBadge>}
      />

      <PanelBody className="gap-3">
        {/* Drawing controls */}
        {drawingActive ? (
          <div className="flex flex-col gap-2 rounded-md border border-accent/30 bg-accent/10 p-3">
            <span className="text-xs leading-snug text-muted-foreground">
              {vertexCount === 0
                ? "Click on the map to add points"
                : vertexCount < 3
                  ? `${count(vertexCount, "point")}, need at least 3`
                  : `${vertexCount} points, ready to confirm`}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                className="flex-1 rounded-md border border-accent/40 bg-accent/15 px-3 py-2 text-sm font-medium text-accent transition-colors duration-fast ease-standard hover:bg-accent/25 hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-transparent disabled:cursor-not-allowed disabled:opacity-40"
                onClick={onConfirmDrawing}
                disabled={!canConfirm}
                title="Finish drawing and name the zone"
              >
                Confirm
              </button>
              <button
                type="button"
                className="rounded-md border border-border bg-transparent px-3 py-2 text-sm text-muted-foreground transition-colors duration-fast ease-standard hover:border-status-error/30 hover:bg-status-error/10 hover:text-status-error focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-transparent"
                onClick={onCancelDrawing}
                title="Cancel drawing (Esc)"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            id="draw-geofence"
            className="w-full rounded-md surface-accent px-3 py-2 text-left text-sm font-medium text-primary-foreground shadow-raised transition-[transform,background-color,box-shadow,color] duration-fast ease-standard hover:shadow-glow-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-transparent active:scale-[0.98]"
            onClick={onStartDrawing}
            title="Outline an area on the map"
          >
            + Draw geofence
          </button>
        )}

        {fences.length === 0 ? (
          <PanelEmptyState icon={<GeofenceIcon />}>
            No geofences yet. Draw one on the map to be told when a vehicle enters or leaves it.
          </PanelEmptyState>
        ) : (
          <LList>
            {fences.map((fence) => (
              <LRow
                key={fence.id}
                tone="idle"
                onSelect={() => showOnMap(...fence.polygon.map(toLatLng))}
                selectLabel={`Show ${fence.name} on the map`}
                primary={
                  <span className="inline-flex max-w-full items-center gap-2 align-bottom">
                    <span
                      aria-hidden="true"
                      data-testid={`swatch-${fence.id}`}
                      className={cn("size-2 shrink-0 rounded-[2px]", !fence.active && "opacity-40")}
                      style={{ backgroundColor: zoneColor(fence) }}
                    />
                    <span className="truncate">{fence.name}</span>
                  </span>
                }
                secondary={fence.active ? "Alerts on" : "Alerts off"}
                meta={
                  <>
                    <Tag tone={fence.color ? "idle" : typeTone(fence.type)}>{fence.type}</Tag>
                    <Switch
                      isSelected={fence.active}
                      onChange={() => onFenceToggle(fence.id)}
                      aria-label={
                        fence.active ? `Deactivate ${fence.name}` : `Activate ${fence.name}`
                      }
                    />
                    <SquaredButton
                      icon={<span aria-hidden="true">×</span>}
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

        <div className="flex flex-col gap-1.5">
          <div className="flex min-h-5 items-center justify-between">
            <span className="text-micro font-medium text-muted-foreground">
              Alerts
              {alerts.length > shownAlerts.length &&
                `, last ${shownAlerts.length} of ${alerts.length}`}
            </span>
            {alerts.length > RECENT_ALERTS && (
              <button
                type="button"
                aria-expanded={allAlerts}
                onClick={() => setAllAlerts((all) => !all)}
                className="rounded-md px-1 py-0.5 text-micro text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {allAlerts ? "Show fewer" : `Show all ${alerts.length}`}
              </button>
            )}
          </div>
          {alerts.length === 0 ? (
            <span className="text-xs text-muted-foreground">No crossings yet.</span>
          ) : (
            <ul className="flex flex-col gap-1">
              {shownAlerts.map((alert, i) => (
                <li
                  key={`${alert.fenceId}-${alert.vehicleId}-${alert.timestamp}-${i}`}
                  className="flex items-baseline gap-2 text-xs"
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
        </div>
      </PanelBody>
    </>
  );
}
