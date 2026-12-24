import type { ErrorInfo, ReactNode } from "react";
import { Component } from "react";
import { Button } from "@/components/ui/button";
import { persistErrorSnapshot } from "@/utils/errorLog";

/** What a fallback needs to say what broke and to offer a way back. */
export interface ErrorFallbackContext {
  error?: Error;
  /** Drops the error and renders the children again, from scratch. */
  reset: () => void;
}

interface Props {
  children: ReactNode;
  /** A node, or a function of the error for a fallback that can retry. */
  fallback?: ReactNode | ((context: ErrorFallbackContext) => ReactNode);
  /**
   * What the children are showing. When it changes, an error from the previous
   * subject is dropped: one vehicle that breaks the inspector must not keep it
   * broken for the next vehicle.
   */
  resetKey?: string;
}

interface State {
  hasError: boolean;
  error?: Error;
}

/**
 * Error Boundary component to catch and handle React component errors
 * Prevents the entire app from crashing when a component error occurs
 */
class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): State {
    // Update state so the next render will show the fallback UI
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    // Log error details to console in development
    console.error("Error caught by ErrorBoundary:", error, errorInfo);
    // Persist a snapshot so the crash is inspectable post-mortem
    persistErrorSnapshot(error, errorInfo);
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) this.reset();
  }

  private reset = (): void => {
    this.setState({ hasError: false, error: undefined });
  };

  render() {
    if (this.state.hasError) {
      const { fallback } = this.props;
      // Custom fallback UI if provided
      if (typeof fallback === "function") {
        return fallback({ error: this.state.error, reset: this.reset });
      }
      if (fallback) {
        return fallback;
      }

      // Default fallback UI
      return (
        <div className="flex h-screen flex-col items-center justify-center gap-4 bg-background p-8 text-center text-foreground">
          <h1 className="text-title font-semibold">Something went wrong</h1>
          <p className="text-muted-foreground">
            {this.state.error?.message || "An unexpected error occurred"}
          </p>
          <Button onClick={() => window.location.reload()}>Reload page</Button>
        </div>
      );
    }

    return this.props.children;
  }
}

export interface SectionErrorFallbackProps {
  section: string;
  error?: Error;
  /** Renders the section again. Without it the only advice is to reload. */
  onRetry?: () => void;
  /** Leaves the section, for one that can be left. */
  onClose?: () => void;
}

/**
 * Lightweight fallback UI for individual sections within the app.
 * Displays an inline error message instead of crashing the whole page.
 */
export function SectionErrorFallback({
  section,
  error,
  onRetry,
  onClose,
}: SectionErrorFallbackProps) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center justify-center p-6 text-center text-muted-foreground"
      role="alert"
    >
      <p className="mb-1 text-title font-semibold text-foreground">{section} failed to load</p>
      <p className="text-label">
        {onRetry
          ? "The rest of the app is still running."
          : "Try reloading the page. If the problem persists, check the browser console."}
      </p>
      {error?.message && (
        <p className="mt-2 max-w-full break-words font-mono text-meta">{error.message}</p>
      )}
      {(onRetry || onClose) && (
        <div className="pointer-events-auto mt-4 flex gap-2">
          {onRetry && (
            <Button size="sm" onClick={onRetry}>
              Retry
            </Button>
          )}
          {onClose && (
            <Button size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export default ErrorBoundary;
