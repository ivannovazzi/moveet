import type { LucideIcon } from "lucide-react";
import { Flag, LogIn, LogOut, MapPin, Route as RouteIcon, Shuffle } from "lucide-react";
import { formatSimulatedTime, toCalendar } from "@/lib/simulatedTime";
import { cn } from "@/lib/utils";
import { Eyebrow, Hairline, mono } from "@/Dock/DockPanelKit";
import { useVehicleEvents, type VehicleEventKind } from "./vehicleEventStore";

/**
 * Chronological (newest first) list of the selected vehicle's recent events,
 * read from the bounded `vehicleEventStore`. A vehicle with no events shows an
 * empty state — the list is never padded with placeholders.
 */
export interface VehicleEventTimelineProps {
  vehicleId: string;
}

const KIND_ICON: Record<VehicleEventKind, LucideIcon> = {
  route: RouteIcon,
  reroute: Shuffle,
  waypoint: MapPin,
  arrival: Flag,
  "geofence-enter": LogIn,
  "geofence-exit": LogOut,
};

const KIND_TONE: Record<VehicleEventKind, string> = {
  route: "bg-muted text-muted-foreground",
  reroute: "bg-status-warn/12 text-status-warn",
  waypoint: "bg-muted text-muted-foreground",
  arrival: "bg-status-ok/12 text-status-ok",
  "geofence-enter": "bg-accent/12 text-accent",
  "geofence-exit": "bg-accent/12 text-accent",
};

export default function VehicleEventTimeline({ vehicleId }: VehicleEventTimelineProps) {
  const events = useVehicleEvents(vehicleId);
  // Newest first; `events` is oldest → newest and owned by the store.
  const ordered = events.slice().reverse();

  return (
    <div className="shrink-0">
      <Hairline />
      <div className="flex items-baseline justify-between gap-3 px-4 pb-2 pt-3">
        <Eyebrow>Events</Eyebrow>
        {ordered.length > 0 && (
          <span className={cn(mono, "text-meta text-muted-foreground")}>
            {ordered.length} recent
          </span>
        )}
      </div>

      {ordered.length === 0 ? (
        <div className="px-4 pb-3 text-meta text-muted-foreground">
          No events recorded for this vehicle.
        </div>
      ) : (
        <ol
          aria-label="Vehicle event timeline"
          className="max-h-[min(26vh,200px)] overflow-y-auto overscroll-contain pb-2"
        >
          {ordered.map((event) => {
            const Icon = KIND_ICON[event.kind];
            return (
              <li
                key={event.id}
                data-kind={event.kind}
                className="flex items-start gap-2.5 border-t border-border-soft px-4 py-2 first:border-t-0"
              >
                <span
                  className={cn(
                    "mt-px flex size-5 shrink-0 items-center justify-center rounded-full",
                    KIND_TONE[event.kind]
                  )}
                >
                  <Icon className="size-3" strokeWidth={2.25} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-label leading-snug text-foreground/90">
                    {event.label}
                  </span>
                  {event.detail && (
                    <span
                      className={cn(mono, "mt-0.5 block truncate text-meta text-muted-foreground")}
                    >
                      {event.detail}
                    </span>
                  )}
                </span>
                <time
                  dateTime={new Date(toCalendar(event.at)).toISOString()}
                  className={cn(mono, "shrink-0 pt-px text-meta text-muted-foreground")}
                >
                  {formatSimulatedTime(event.at, { seconds: true })}
                </time>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
