import { formatSimulatedTime, simulatedNow } from "@/lib/simulatedTime";

/**
 * The one place a length of time turns into text. It used to be eight private
 * copies, which printed the same six minutes as "346s", "6m", "6 min" and
 * "5m 46s". Three forms, by what the reader does with it:
 *
 *  • `formatDuration`: an estimate, to one or two units. "45 s", "6 min".
 *  • `formatExactDuration`: a length somebody set or measured. "1 min 30 s".
 *  • `formatClock`: something that ticks, or a position on a timeline. "5:46".
 */

/**
 * Seconds → "45 s" / "12 min" / "1 h 5 min".
 *
 * Returns `empty` (default "—") for anything that is not a positive finite
 * number, so a missing ETA reads as a gap rather than "0 s" — the simulator
 * omits the field entirely for an unrouted vehicle, and inventing a zero there
 * would say "arriving now".
 */
export function formatDuration(seconds: number | null | undefined, empty = "—"): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return empty;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const totalMinutes = Math.round(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
}

/** Seconds → "45 s" / "1 min 30 s" / "2 min" / "1 h 5 min". Seconds are dropped from an hour up. */
export function formatExactDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} s`;
  if (total >= 3600) return formatDuration(total);
  const rest = total % 60;
  return rest ? `${Math.floor(total / 60)} min ${rest} s` : `${total / 60} min`;
}

/** Seconds → "0:45" / "5:46" / "1:02:05". Never negative. */
export function formatClock(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const pad = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(total / 60);
  const rest = pad(total % 60);
  return minutes < 60
    ? `${minutes}:${rest}`
    : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${rest}`;
}

/**
 * Arrival time for an ETA, as "14:32" on the simulated clock.
 *
 * The number an operator actually acts on: "18 minutes" has to be added to the
 * current time before it means anything, and the time it is read against is the
 * one in the dock. `now` is a simulated timestamp, injectable so tests don't
 * depend on the moment they run.
 */
export function formatArrivalTime(
  seconds: number | null | undefined,
  now: number = simulatedNow(),
  empty = "—"
): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return empty;
  return formatSimulatedTime(now + seconds * 1000);
}
