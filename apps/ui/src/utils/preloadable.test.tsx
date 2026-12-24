import { act, render, screen } from "@testing-library/react";
import { Suspense, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import ErrorBoundary from "@/components/ErrorBoundary";
import { preloadable } from "./preloadable";

function Panel({ name }: { name: string }) {
  const [presses, setPresses] = useState(0);
  return (
    <button type="button" onClick={() => setPresses((n) => n + 1)}>
      {name} {presses}
    </button>
  );
}
const load = () => vi.fn(async () => ({ default: Panel }));

describe("preloadable", () => {
  it("shows the fallback until the module has loaded", async () => {
    const Lazy = preloadable(load());
    render(<Lazy name="Fleet" />, {
      wrapper: ({ children }) => <Suspense fallback="wait">{children}</Suspense>,
    });
    expect(screen.getByText("wait")).toBeInTheDocument();
    expect(await screen.findByText("Fleet 0")).toBeInTheDocument();
  });

  it("renders at once, without a fallback, after a preload", async () => {
    const loader = load();
    const Lazy = preloadable(loader);
    await Lazy.preload();
    render(<Lazy name="Fleet" />);
    expect(screen.getByText("Fleet 0")).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("keeps its state and the focus when it renders again after loading", async () => {
    const loader = load();
    const Lazy = preloadable(loader);
    const { rerender } = render(
      <Suspense>
        <Lazy name="Fleet" />
      </Suspense>
    );
    const button = await screen.findByText("Fleet 0");
    button.focus();
    act(() => button.click());
    await act(() => Lazy.preload());
    rerender(
      <Suspense>
        <Lazy name="Jobs" />
      </Suspense>
    );
    expect(screen.getByText("Jobs 1")).toBe(button);
    expect(button).toHaveFocus();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("shows the error of a failed load, and loads again on Retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    const loader = load();
    loader.mockRejectedValueOnce(new Error("offline"));
    const Lazy = preloadable(loader);
    render(
      <ErrorBoundary
        fallback={({ error, reset }) => (
          <button type="button" onClick={reset}>
            Retry after {error?.message}
          </button>
        )}
      >
        <Suspense fallback="wait">
          <Lazy name="Fleet" />
        </Suspense>
      </ErrorBoundary>
    );
    const retry = await screen.findByText("Retry after offline");
    expect(loader).toHaveBeenCalledTimes(1);

    now.mockReturnValue(3000);
    act(() => retry.click());
    expect(await screen.findByText("Fleet 0")).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("tries again after a load that failed", async () => {
    const loader = load();
    loader.mockRejectedValueOnce(new Error("offline"));
    const Lazy = preloadable(loader);
    await expect(Lazy.preload()).rejects.toThrow("offline");
    await Lazy.preload();
    render(<Lazy name="Fleet" />);
    expect(screen.getByText("Fleet 0")).toBeInTheDocument();
  });
});
