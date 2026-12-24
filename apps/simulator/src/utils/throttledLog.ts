/**
 * Rate-limits a repeated log line: the first one goes out at once, then at most
 * one per `intervalMs`, carrying how many were held back. Wall time, because it
 * protects the log, not the simulation.
 */
export function createThrottledLog(
  write: (message: string) => void,
  intervalMs = 5_000
): (message: string) => void {
  let lastAt = Number.NEGATIVE_INFINITY;
  let suppressed = 0;
  return (message) => {
    const now = Date.now();
    if (now - lastAt < intervalMs) {
      suppressed++;
      return;
    }
    write(suppressed > 0 ? `${message} (${suppressed} similar suppressed)` : message);
    lastAt = now;
    suppressed = 0;
  };
}
