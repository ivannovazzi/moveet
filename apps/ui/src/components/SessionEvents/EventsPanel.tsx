import { usePlaceName } from "@/hooks/usePlaceName";
import { showOnMap } from "@/lib/mapFocus";
import { formatSimulatedTime } from "@/lib/simulatedTime";
import { cn } from "@/lib/utils";
import { formatClock } from "@/utils/duration";
import type { ReplayStatus } from "@/types";
import { ClockIcon } from "@/components/Icons";
import { PanelEmptyState } from "@/Controls/PanelPrimitives";
import { ROW_ACTION, Tag, mono, type StatusTone } from "@/Dock/DockPanelKit";
import {
  useEvictedSessionEvents,
  useSessionEvents,
  type SessionEvent,
  type SessionEventCategory,
} from "./sessionEventStore";

/**
 * Everything that happened this session: incidents, geofence crossings,
 * dispatches, newest first.
 *
 * This replaces the timeline strip that used to run along the bottom of the
 * app. The strip drew each event as a tick on a time axis, which is the right
 * shape for a recording and the wrong one for a live session: a live session
 * cannot be scrubbed, so the axis was unreadable and the ticks were unlabelled
 * marks you had to hover to identify. It said "Live" where a scrubber would be,
 * and took a band off the bottom of the map to do it.
 *
 * A log is what the data actually is. The same `sessionEventStore` fills it, so
 * nothing is lost; a replay still scrubs from the dock's own transport, where
 * the playback controls already live (see `ReplayRail`).
 */
export interface EventsPanelProps {
  /** Live or replaying — a replayed event can be seeked to, a live one cannot. */
  replayStatus: ReplayStatus;
  /** Same handler the replay transport's scrubber uses. Offset into the recording, ms. */
  onSeek: (timestamp: number) => void | Promise<void>;
  /** Live fallback: select the vehicle the event belongs to. */
  onSelectVehicle: (id: string) => void;
}

const CATEGORY_NAME: Record<SessionEventCategory, string> = {
  incident: "Incident",
  "incident-over": "Cleared",
  "geofence-enter": "Geofence in",
  "geofence-exit": "Geofence out",
  dispatch: "Dispatch",
};

const CATEGORY_TONE: Record<SessionEventCategory, StatusTone> = {
  incident: "error",
  "incident-over": "ok",
  "geofence-enter": "accent",
  "geofence-exit": "accent",
  dispatch: "ok",
};

export const EMPTY_COPY = "Incidents, geofence crossings and dispatches will appear here.";

export default function EventsPanel({ replayStatus, onSeek, onSelectVehicle }: EventsPanelProps) {
  const events = useSessionEvents();
  const evicted = useEvictedSessionEvents();
  const replaying = replayStatus.mode === "replay";

  if (events.length === 0) {
    return (
      <PanelEmptyState icon={<ClockIcon />} title="No events yet">
        {EMPTY_COPY}
      </PanelEmptyState>
    );
  }

  // Newest first: the question this answers is "what just happened", and the
  // answer should not be at the bottom of a list that grows all session.
  const rows = [...events].reverse();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {rows.map((event) => (
          <EventRow
            key={event.id}
            event={event}
            replaying={replaying}
            onSeek={onSeek}
            onSelectVehicle={onSelectVehicle}
          />
        ))}
      </ul>
      {evicted > 0 && (
        // A bounded window that silently discards its own history is a log that
        // lies about its extent.
        <p className="shrink-0 border-t border-border-soft px-4 py-2 text-meta text-muted-foreground">
          {`${evicted} earlier ${evicted === 1 ? "event" : "events"} dropped from the window.`}
        </p>
      )}
    </div>
  );
}

function EventRow({
  event,
  replaying,
  onSeek,
  onSelectVehicle,
}: {
  event: SessionEvent;
  replaying: boolean;
  onSeek: EventsPanelProps["onSeek"];
  onSelectVehicle: EventsPanelProps["onSelectVehicle"];
}) {
  // Replaying, a row seeks the recording to the moment it describes; live,
  // there is nothing to seek to, so it shows the vehicle or the place instead. A row with
  // neither is a readout, not a control, and says so by not being a button.
  const seekable = replaying && event.replayTime != null;
  const selectable = !replaying && event.vehicleId != null;
  const locatable = !replaying && event.position != null;
  const actionable = seekable || selectable || locatable;
  const place = usePlaceName();
  const detail = event.detail ?? (event.position && place(event.position));

  const body = (
    <>
      <span className={cn(mono, "w-14 shrink-0 text-meta text-muted-foreground")}>
        {replaying && event.replayTime != null
          ? formatClock(event.replayTime / 1000)
          : formatSimulatedTime(event.at, { seconds: true })}
      </span>
      {/* Wraps rather than truncates: the names at its end are the news. */}
      <span className="min-w-0 flex-1 break-words text-label text-foreground first-letter:uppercase">
        {event.label}
        {detail && <span className="block text-meta text-muted-foreground"> {detail}</span>}
      </span>
      <Tag tone={CATEGORY_TONE[event.category]}>{CATEGORY_NAME[event.category]}</Tag>
    </>
  );

  const rowClass = "flex w-full items-baseline gap-2.5 px-4 py-2 text-left";
  const itemClass = "border-t border-border-soft first:border-t-0";

  if (!actionable) {
    return <li className={cn(itemClass, rowClass, "text-muted-foreground")}>{body}</li>;
  }

  return (
    <li className={itemClass}>
      <button
        type="button"
        onClick={() => {
          if (seekable && event.replayTime != null) void onSeek(event.replayTime);
          else if (event.vehicleId) onSelectVehicle(event.vehicleId);
          else if (event.position) showOnMap(event.position);
        }}
        title={
          seekable
            ? "Seek the recording here"
            : selectable
              ? "Show this vehicle"
              : "Show this place on the map"
        }
        className={cn(rowClass, ROW_ACTION, "cursor-pointer")}
      >
        {body}
      </button>
    </li>
  );
}
