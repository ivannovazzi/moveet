import { Button } from "@/components/ui/button";
import type { LoadProblem } from "@/hooks/useLoadProblem";
import { cn } from "@/lib/utils";
import { config } from "@/utils/config";

interface LoadingOverlayProps {
  visible: boolean;
  /** Why it is taking long, once it has (see `useLoadProblem`). */
  problem?: LoadProblem | null;
  onRetry?: () => void;
}

const Code = ({ children }: { children: React.ReactNode }) => (
  <code className="rounded border border-border bg-foreground/[0.04] px-1 py-px font-mono text-meta text-foreground">
    {children}
  </code>
);

const TITLE: Record<LoadProblem, string> = {
  unreachable: "The simulator is not answering",
  blocked: "The simulator refused this page",
  unauthorized: "The simulator wants a token",
  slow: "Still loading the map",
};

function Explanation({ problem }: { problem: LoadProblem }) {
  switch (problem) {
    case "unreachable":
      return (
        <>
          <p>
            Start it with <Code>npm run dev:sim</Code> from the repository root, or set{" "}
            <Code>VITE_API_URL</Code> if it runs somewhere else.
          </p>
          <p>This page connects by itself as soon as it answers.</p>
        </>
      );
    case "blocked":
      return (
        <p>
          It is running, but the browser may not read its answers. Add{" "}
          <Code>{window.location.origin}</Code> to <Code>CORS_ORIGINS</Code> on the simulator and
          restart it.
        </p>
      );
    case "unauthorized":
      return (
        <p>
          It has <Code>API_TOKEN</Code> set. Build the UI with the same value in{" "}
          <Code>VITE_API_TOKEN</Code>.
        </p>
      );
    case "slow":
      return <p>The simulator is answering. A large road network can take a while.</p>;
  }
}

export default function LoadingOverlay({ visible, problem = null, onRetry }: LoadingOverlayProps) {
  return (
    <div
      className={cn(
        "fixed inset-0 z-50 grid place-items-center gap-4 bg-background/70 p-4 backdrop-blur transition-opacity duration-500",
        // The blank spinner lets the pointer through; once there is something
        // to press, the overlay is the page.
        !(visible && problem) && "pointer-events-none",
        !visible && "invisible opacity-0"
      )}
      role="status"
      aria-label="Loading map data"
      aria-hidden={!visible}
    >
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <div className="size-10 animate-spin rounded-full border-[3px] border-border border-t-accent" />
        {visible && problem ? (
          <>
            <div className="flex flex-col gap-1">
              <p className="text-title font-semibold text-foreground">{TITLE[problem]}</p>
              <p className="break-all font-mono text-label text-muted-foreground">
                {config.apiUrl}
              </p>
            </div>
            <div className="flex flex-col gap-2 text-body text-muted-foreground">
              <Explanation problem={problem} />
            </div>
            {problem !== "slow" && onRetry && (
              <Button size="sm" onClick={onRetry}>
                Retry
              </Button>
            )}
          </>
        ) : (
          <span className="text-sm tracking-wide text-muted-foreground">Loading…</span>
        )}
      </div>
    </div>
  );
}
