import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ErrorBoundary, { SectionErrorFallback } from "./ErrorBoundary";
import {
  persistErrorSnapshot,
  ERROR_LOG_STORAGE_KEY,
  ERROR_LOG_MAX_ENTRIES,
} from "@/utils/errorLog";
import type { ErrorSnapshot } from "@/utils/errorLog";
import { createMemoryLocalStorage } from "@/test/mocks/localStorage";

// Component that throws an error for testing
const ThrowError = ({ message = "Test error" }: { message?: string }) => {
  throw new Error(message);
};

const WorkingComponent = ({ text = "Working Component" }: { text?: string }) => <div>{text}</div>;

describe("ErrorBoundary", () => {
  // Suppress console.error noise from React and ErrorBoundary during expected error tests
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("should render children when there is no error", () => {
    render(
      <ErrorBoundary>
        <WorkingComponent />
      </ErrorBoundary>
    );

    expect(screen.getByText("Working Component")).toBeInTheDocument();
  });

  it("should render error UI when child component throws", () => {
    render(
      <ErrorBoundary>
        <ThrowError />
      </ErrorBoundary>
    );

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("Test error")).toBeInTheDocument();
    expect(screen.getByText("Reload page")).toBeInTheDocument();
  });

  it("should render custom fallback when provided", () => {
    const customFallback = <div>Custom Error UI</div>;

    render(
      <ErrorBoundary fallback={customFallback}>
        <ThrowError />
      </ErrorBoundary>
    );

    expect(screen.getByText("Custom Error UI")).toBeInTheDocument();
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
  });

  it("should render SectionErrorFallback with section name", () => {
    render(
      <ErrorBoundary fallback={<SectionErrorFallback section="Map" />}>
        <ThrowError />
      </ErrorBoundary>
    );

    expect(screen.getByText("Map failed to load")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Try reloading the page. If the problem persists, check the browser console."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  describe("independent boundaries", () => {
    it("one section crashing does not affect sibling sections", () => {
      render(
        <div>
          <ErrorBoundary fallback={<SectionErrorFallback section="Map" />}>
            <ThrowError message="Map exploded" />
          </ErrorBoundary>
          <ErrorBoundary fallback={<SectionErrorFallback section="Controls" />}>
            <WorkingComponent text="Controls are fine" />
          </ErrorBoundary>
        </div>
      );

      // Map section shows its error fallback
      expect(screen.getByText("Map failed to load")).toBeInTheDocument();

      // Controls section still renders normally
      expect(screen.getByText("Controls are fine")).toBeInTheDocument();
    });

    it("both sections can independently fail with their own fallbacks", () => {
      render(
        <div>
          <ErrorBoundary fallback={<SectionErrorFallback section="Map" />}>
            <ThrowError message="Map error" />
          </ErrorBoundary>
          <ErrorBoundary fallback={<SectionErrorFallback section="Controls" />}>
            <ThrowError message="Controls error" />
          </ErrorBoundary>
          <ErrorBoundary>
            <WorkingComponent text="Other content OK" />
          </ErrorBoundary>
        </div>
      );

      // Both sections show their respective fallbacks
      expect(screen.getByText("Map failed to load")).toBeInTheDocument();
      expect(screen.getByText("Controls failed to load")).toBeInTheDocument();

      // Unaffected section still works
      expect(screen.getByText("Other content OK")).toBeInTheDocument();
    });
  });
});

describe("error persistence", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The Node test runtime's localStorage global throws on access — use a
    // working in-memory implementation for persistence assertions.
    vi.stubGlobal("localStorage", createMemoryLocalStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function readLog(): ErrorSnapshot[] {
    return JSON.parse(localStorage.getItem(ERROR_LOG_STORAGE_KEY) ?? "[]");
  }

  it("persists a snapshot to localStorage when a child throws", () => {
    render(
      <ErrorBoundary>
        <ThrowError message="Persisted crash" />
      </ErrorBoundary>
    );

    const log = readLog();
    expect(log.length).toBeGreaterThanOrEqual(1);
    expect(log[0].message).toBe("Persisted crash");
    expect(log[0].componentStack).toBeTruthy();
    expect(log[0].stack).toBeTruthy();
    expect(new Date(log[0].timestamp).getTime()).not.toBeNaN();
  });

  it("keeps newest entries first and caps the log size", () => {
    for (let i = 0; i < ERROR_LOG_MAX_ENTRIES + 5; i++) {
      persistErrorSnapshot(new Error(`crash ${i}`));
    }

    const log = readLog();
    expect(log).toHaveLength(ERROR_LOG_MAX_ENTRIES);
    expect(log[0].message).toBe(`crash ${ERROR_LOG_MAX_ENTRIES + 4}`);
  });

  it("recovers from corrupt existing log data", () => {
    localStorage.setItem(ERROR_LOG_STORAGE_KEY, "not json {{{");
    persistErrorSnapshot(new Error("after corruption"));

    // Corrupt data is discarded and the fresh snapshot is still recorded.
    const log = readLog();
    expect(log).toHaveLength(1);
    expect(log[0].message).toBe("after corruption");
  });
});

describe("recovering from an error", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  function Flaky({ broken }: { broken: { current: boolean } }) {
    if (broken.current) throw new Error("bad row");
    return <div>Panel is back</div>;
  }

  it("retries in place once the cause is gone", async () => {
    const broken = { current: true };
    render(
      <ErrorBoundary
        fallback={({ error, reset }) => (
          <SectionErrorFallback section="Fleet" error={error} onRetry={reset} />
        )}
      >
        <Flaky broken={broken} />
      </ErrorBoundary>
    );
    expect(screen.getByText("bad row")).toBeInTheDocument();

    broken.current = false;
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(screen.getByText("Panel is back")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the fallback again when a retry fails the same way", async () => {
    render(
      <ErrorBoundary
        fallback={({ reset }) => <SectionErrorFallback section="Fleet" onRetry={reset} />}
      >
        <Flaky broken={{ current: true }} />
      </ErrorBoundary>
    );
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("Fleet failed to load")).toBeInTheDocument();
  });

  it("offers a way out when the caller has one", async () => {
    const onClose = vi.fn();
    render(<SectionErrorFallback section="Fleet" onRetry={vi.fn()} onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("drops the error when it starts showing something else", () => {
    const ui = (resetKey: string, broken: boolean) => (
      <ErrorBoundary resetKey={resetKey} fallback={<div>broken</div>}>
        <Flaky broken={{ current: broken }} />
      </ErrorBoundary>
    );
    const { rerender } = render(ui("van-1", true));
    expect(screen.getByText("broken")).toBeInTheDocument();

    rerender(ui("van-1", false));
    expect(screen.getByText("broken")).toBeInTheDocument();

    rerender(ui("van-2", false));
    expect(screen.getByText("Panel is back")).toBeInTheDocument();
  });
});

describe("SectionErrorFallback", () => {
  it("renders with the provided section name", () => {
    render(<SectionErrorFallback section="Sidebar" />);

    expect(screen.getByText("Sidebar failed to load")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
