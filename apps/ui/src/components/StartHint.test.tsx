import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import StartHint from "./StartHint";

const noop = () => {};

describe("StartHint", () => {
  it("renders while the simulation is idle and ready", () => {
    render(<StartHint running={false} ready onStart={noop} />);
    expect(screen.getByText("Simulation is paused")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start simulation" })).toBeInTheDocument();
  });

  it("does not promise vehicles that are already on the map", () => {
    render(<StartHint running={false} ready onStart={noop} />);
    expect(screen.getByRole("status")).toHaveTextContent("Start it to get the vehicles moving.");
  });

  it("renders nothing while the simulation is running", () => {
    const { container } = render(<StartHint running ready onStart={noop} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing before the app is ready", () => {
    const { container } = render(<StartHint running={false} ready={false} onStart={noop} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("disappears once the run begins and stays gone when paused again", () => {
    const { container, rerender } = render(<StartHint running={false} ready onStart={noop} />);
    expect(screen.getByText("Simulation is paused")).toBeInTheDocument();

    rerender(<StartHint running ready onStart={noop} />);
    expect(container).toBeEmptyDOMElement();

    // Pausing later must not resurrect the first-run tutorial.
    rerender(<StartHint running={false} ready onStart={noop} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("calls onStart when the start button is pressed", async () => {
    const user = userEvent.setup();
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(<StartHint running={false} ready onStart={onStart} />);

    await user.click(screen.getByRole("button", { name: "Start simulation" }));

    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("shows a pending state while starting", async () => {
    const user = userEvent.setup();
    let resolveStart: () => void = noop;
    const onStart = vi.fn(() => new Promise<void>((resolve) => (resolveStart = resolve)));
    render(<StartHint running={false} ready onStart={onStart} />);

    await user.click(screen.getByRole("button", { name: "Start simulation" }));
    expect(await screen.findByText("Starting…")).toBeInTheDocument();

    resolveStart();
    await waitFor(() => expect(screen.getByText("Start simulation")).toBeInTheDocument());
  });

  it("can be dismissed permanently", async () => {
    const user = userEvent.setup();
    const { container } = render(<StartHint running={false} ready onStart={noop} />);
    // Let the entrance settle before dismissing. Without this the test takes
    // whichever path the mount's rAF happened to reach: still `entering` (the
    // hint closes on the spot) or already `open` (it animates away over 150ms).
    // CI drew the slow one; pinning it here means this always covers that path.
    await waitFor(() => expect(screen.getByRole("status")).toHaveAttribute("data-state", "open"));

    await user.click(screen.getByRole("button", { name: "Dismiss" }));

    // Waited for, not asserted on the spot: the hint animates away rather than
    // popping, so it is still mounted in its `closing` state for the exit's
    // 150ms. It vanishes instantly only when the dismissal beats the entrance's
    // rAF, which is a race the assertion should not be built on — it held
    // locally and lost on CI.
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("asks the toasts to leave it room, and takes that back when it goes", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(50);
    const room = () => document.documentElement.style.getPropertyValue("--shell-hint");
    const { unmount } = render(<StartHint running={false} ready onStart={vi.fn()} />);
    expect(room()).toBe("62px");
    unmount();
    expect(room()).toBe("");
    vi.restoreAllMocks();
  });
});
