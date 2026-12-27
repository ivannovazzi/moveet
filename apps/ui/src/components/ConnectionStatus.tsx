import { formatStaleSince } from "@/hooks/staleData";
import { cn } from "@/lib/utils";
import type { ConnectionStateInfo } from "@/utils/wsClient";

interface ConnectionStatusProps {
  connectionInfo: ConnectionStateInfo;
  /** Reconnects now: skips the wait, or starts over after giving up. */
  onRetry?: () => void;
  /** When the last data arrived, so the banner can date what is on screen. */
  staleSince?: number | null;
}

/**
 * The simulator went away. A row above the map and the console rather than a
 * strip over them: it used to lie on top of the search bar and the health
 * lamps, which are what an operator looks at to find out what happened.
 */
export default function ConnectionStatus({
  connectionInfo,
  onRetry,
  staleSince = null,
}: ConnectionStatusProps) {
  const { state, attempt, maxAttempts } = connectionInfo;

  if (state === "connected" || state === "connecting") return null;

  const isReconnecting = state === "reconnecting";

  return (
    <div
      className={cn(
        "flex shrink-0 animate-fade-in-fast flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-1.5",
        "text-center text-label font-medium tracking-tight text-background",
        isReconnecting ? "bg-status-warn" : "bg-status-error"
      )}
      role="alert"
      data-testid="connection-status"
    >
      {isReconnecting ? (
        <span className="inline-flex items-center gap-1.5">
          Reconnecting…{" "}
          <span className="tabular-nums">
            (attempt {attempt + 1}/{maxAttempts})
          </span>
        </span>
      ) : (
        <span>Disconnected</span>
      )}
      {staleSince !== null && (
        <span className="tabular-nums">Last update {formatStaleSince(staleSince)}</span>
      )}
      {(onRetry || !isReconnecting) && (
        <button
          type="button"
          onClick={onRetry}
          className="rounded-control border border-background/60 px-2 py-0.5 text-label font-semibold transition-colors duration-fast ease-standard hover:bg-background/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-background"
          data-testid="connection-retry"
        >
          {isReconnecting ? "Retry now" : "Retry"}
        </button>
      )}
      {!isReconnecting && <span>or refresh the page</span>}
    </div>
  );
}
