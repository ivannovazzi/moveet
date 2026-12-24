import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { mono } from "@/Dock/DockPanelKit";
import { formatClock, humanize } from "@/lib/scenarioRuns";

export interface TimelineEvent {
  /** Position in the document, which is its identity here. */
  index: number;
  at: number;
  type: string;
  invalid: boolean;
}

export interface TimelineProps {
  events: TimelineEvent[];
  duration: number;
  selected: number | null;
  onSelect: (index: number) => void;
  onMove: (index: number, at: number) => void;
}

const LANES = 4;
/** Share of the track a marker takes, for deciding what overlaps. */
const MARKER = 0.035;

/** Puts events that would overlap on separate lanes, reusing lanes past the last. */
export function assignLanes(events: TimelineEvent[], duration: number): Map<number, number> {
  const ends = new Array<number>(LANES).fill(Number.NEGATIVE_INFINITY);
  const lanes = new Map<number, number>();
  for (const { index, at } of [...events].sort((a, b) => a.at - b.at)) {
    const start = at / duration;
    const free = ends.findIndex((end) => end <= start);
    const lane = free === -1 ? ends.indexOf(Math.min(...ends)) : free;
    ends[lane] = start + MARKER;
    lanes.set(index, lane);
  }
  return lanes;
}

/**
 * The scenario from start to end with a handle for each event. A handle is a
 * slider: arrow keys move it by a second, Page Up and Page Down by ten, and it
 * can be dragged.
 */
export default function Timeline({ events, duration, selected, onSelect, onMove }: TimelineProps) {
  const track = useRef<HTMLDivElement>(null);
  const span = duration > 0 ? duration : 1;
  const lanes = assignLanes(events, span);
  const rows = Math.max(1, ...[...lanes.values()].map((lane) => lane + 1));
  const clamp = (at: number) => Math.min(span, Math.max(0, at));

  const onKeyDown = (event: KeyboardEvent, { index, at }: TimelineEvent) => {
    const moves: Record<string, number> = {
      ArrowRight: at + 1,
      ArrowUp: at + 1,
      ArrowLeft: at - 1,
      ArrowDown: at - 1,
      PageUp: at + 10,
      PageDown: at - 10,
      Home: 0,
      End: span,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    event.stopPropagation();
    onMove(index, clamp(moves[event.key]));
  };

  const onDrag = (event: PointerEvent<HTMLButtonElement>, index: number) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || !track.current) return;
    const { left, width } = track.current.getBoundingClientRect();
    if (width > 0) onMove(index, clamp(Math.round(((event.clientX - left) / width) * span)));
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="rounded-md border border-border-soft bg-foreground/[0.03] px-2.5 py-2">
        <div ref={track} className="relative isolate" style={{ height: rows * 20 }}>
          {events.map((event) => {
            const { index, at, type, invalid } = event;
            const isSelected = index === selected;
            return (
              <button
                key={index}
                type="button"
                role="slider"
                aria-label={`${humanize(type)}, event time`}
                aria-valuemin={0}
                aria-valuemax={span}
                aria-valuenow={at}
                aria-valuetext={formatClock(at)}
                title={`${formatClock(at)} ${humanize(type)}`}
                onClick={() => onSelect(index)}
                onKeyDown={(e) => onKeyDown(e, event)}
                onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
                onPointerMove={(e) => onDrag(e, index)}
                className={cn(
                  "absolute h-4 w-2 -translate-x-1/2 cursor-ew-resize touch-none rounded-[2px] transition-colors duration-fast ease-standard",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  // 24 by 24 px to hit, under the marks so that it takes no click from a neighbour's.
                  "before:absolute before:-inset-x-2 before:-inset-y-1 before:-z-10 before:content-['']",
                  invalid
                    ? "bg-status-error"
                    : isSelected
                      ? "bg-accent"
                      : "bg-muted-foreground/60 hover:bg-foreground",
                  isSelected && "ring-2 ring-accent/40"
                )}
                style={{ left: `${(clamp(at) / span) * 100}%`, top: lanes.get(index)! * 20 + 2 }}
              />
            );
          })}
        </div>
      </div>
      <div
        className={cn(mono, "flex justify-between px-1 text-micro text-muted-foreground")}
        aria-hidden
      >
        {[0, 0.25, 0.5, 0.75, 1].map((share) => (
          <span key={share}>{formatClock(share * span)}</span>
        ))}
      </div>
    </div>
  );
}
