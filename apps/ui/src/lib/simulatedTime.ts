import type { ClockState } from "@/types";

/**
 * The simulator's timeline, as far as the dashboard knows it. Incident expiry,
 * job SLAs and condition windows are stamped on that timeline, which stands
 * still while the simulation is stopped and runs faster than real time above
 * 1x, so a countdown against `Date.now()` would be wrong.
 *
 * Anchored by every `status` and `clock` frame and extrapolated in between.
 * Before the first anchor (or against a simulator that does not publish its
 * timeline) it is the wall clock.
 */
interface Anchor {
  timeline: number;
  wall: number;
  /** Simulated ms per real ms. */
  rate: number;
}

const WALL_CLOCK: Anchor = { timeline: 0, wall: 0, rate: 1 };

let anchor = WALL_CLOCK;
const listeners = new Set<() => void>();

/**
 * How far the calendar (the time of day the simulated world shows) is ahead of
 * the timeline, from which timestamp on. The two advance together until someone
 * sets the clock or resets, so this has one entry per jump: an event keeps the
 * time of day it happened at.
 */
let calendar: { from: number; offset: number }[] = [];
/** Rounding between two readings is not a jump. */
const JUMP_MS = 1000;
const MAX_JUMPS = 100;

function readCalendar(timeline: number, currentTime: string): void {
  const offset = Date.parse(currentTime) - timeline;
  if (!Number.isFinite(offset)) return;
  // The simulator restarted: what came after this moment never happened.
  calendar = calendar.filter((jump) => jump.from <= timeline);
  const last = calendar[calendar.length - 1];
  if (last && Math.abs(last.offset - offset) < JUMP_MS) return;
  calendar = [...calendar, { from: timeline, offset }].slice(-MAX_JUMPS);
}

/** Takes a reading of the simulator's clock. `running` false freezes it. */
export function anchorSimulatedTime(clock: ClockState | undefined, running: boolean): void {
  if (clock?.timeline === undefined) return;
  const speed = clock.achievedMultiplier ?? clock.speedMultiplier;
  anchor = { timeline: clock.timeline, wall: Date.now(), rate: running ? speed : 0 };
  readCalendar(clock.timeline, clock.currentTime);
  for (const listener of listeners) listener();
}

/** Simulated timestamp right now, comparable with those the simulator sends. */
export function simulatedNow(): number {
  return anchor.timeline + (Date.now() - anchor.wall) * anchor.rate;
}

/** The time of day in the simulated world at a simulated timestamp, as epoch ms. */
export function toCalendar(timestamp: number): number {
  let offset = calendar[0]?.offset ?? 0;
  for (const jump of calendar) if (jump.from <= timestamp) offset = jump.offset;
  return timestamp + offset;
}

/**
 * A simulated timestamp as the simulated world's clock shows it: `17:05`, or
 * `17:05:09` with seconds. The one format for every time of day on screen, so
 * an arrival, an alert and a chart can be read against the clock in the dock.
 */
export function formatSimulatedTime(timestamp: number, { seconds = false } = {}): string {
  return formatTimeOfDay(toCalendar(timestamp), { seconds });
}

/** The same format for a real point in time (stored history, recordings). */
export function formatTimeOfDay(epochMs: number, { seconds = false } = {}): string {
  if (!Number.isFinite(epochMs)) return "—";
  return new Date(epochMs).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
    hourCycle: "h23",
  });
}

/** Whether the simulator has said what time it is there. */
export function isSimulatedTimeKnown(): boolean {
  return calendar.length > 0;
}

/** Real ms until `simMs` of simulated time have passed; Infinity while stopped. */
export function realDelay(simMs: number): number {
  return anchor.rate > 0 ? simMs / anchor.rate : Number.POSITIVE_INFINITY;
}

/** Calls back whenever the timeline is re-anchored. Returns the unsubscribe. */
export function onSimulatedTimeAnchor(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Back to the wall clock. For tests. */
export function resetSimulatedTime(): void {
  anchor = WALL_CLOCK;
  calendar = [];
}
