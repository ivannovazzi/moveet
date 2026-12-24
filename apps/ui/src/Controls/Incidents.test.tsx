import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Incidents from "./Incidents";
import type { IncidentDTO } from "@/types";
import { controlsRef, setMapControlsRef } from "@/components/Map/providers/controls";

const mockIncident = (overrides?: Partial<IncidentDTO>): IncidentDTO => ({
  id: "inc-1",
  edgeIds: ["edge-1", "edge-2"],
  type: "accident",
  severity: 0.7,
  speedFactor: 0.3,
  startTime: Date.now() - 60000,
  duration: 180000,
  expiresAt: Date.now() + 120000,
  autoClears: true,
  position: [-1.286, 36.817],
  ...overrides,
});

const noop = vi.fn(() => Promise.resolve());

describe("Incidents", () => {
  it("renders header with title", () => {
    render(<Incidents incidents={[]} createRandom={noop} remove={noop} onPlace={noop} />);
    expect(screen.getByRole("heading", { name: "Incidents" })).toBeInTheDocument();
  });

  it("shows empty state when no incidents", () => {
    render(<Incidents incidents={[]} createRandom={noop} remove={noop} onPlace={noop} />);
    expect(screen.getByText("No active incidents")).toBeInTheDocument();
  });

  it("renders incident items with type labels", () => {
    const incidents = [
      mockIncident({ id: "inc-1", type: "accident" }),
      mockIncident({ id: "inc-2", type: "closure" }),
      mockIncident({ id: "inc-3", type: "construction" }),
    ];
    render(<Incidents incidents={incidents} createRandom={noop} remove={noop} onPlace={noop} />);
    expect(screen.getByText("accident")).toBeInTheDocument();
    expect(screen.getByText("closure")).toBeInTheDocument();
    expect(screen.getByText("construction")).toBeInTheDocument();
  });

  it("surfaces severity in a word, with the percentage behind it", () => {
    render(
      <Incidents
        incidents={[mockIncident({ severity: 0.7 })]}
        createRandom={noop}
        remove={noop}
        onPlace={noop}
      />
    );
    expect(screen.getByTitle("Severity 70%")).toBeInTheDocument();
  });

  it("gives a closure no severity: the road is closed whatever the number says", () => {
    render(
      <Incidents
        incidents={[
          mockIncident({ type: "closure", severity: 0.68, duration: null, expiresAt: null }),
        ]}
        createRandom={noop}
        remove={noop}
        onPlace={noop}
      />
    );
    expect(screen.getByText("Road closed")).toBeInTheDocument();
    expect(screen.queryByTitle(/Severity/)).not.toBeInTheDocument();
    expect(screen.getByText("until removed")).toBeInTheDocument();
  });

  it("tones the severity tag by threshold", () => {
    const { rerender } = render(
      <Incidents
        incidents={[mockIncident({ severity: 0.5 })]}
        createRandom={noop}
        remove={noop}
        onPlace={noop}
      />
    );
    // 0.33–0.66 → amber (warn).
    expect(screen.getByTitle("Severity 50%").parentElement?.className).toContain("status-warn");

    // ≥ 0.66 → red (error).
    rerender(
      <Incidents
        incidents={[mockIncident({ severity: 0.8 })]}
        createRandom={noop}
        remove={noop}
        onPlace={noop}
      />
    );
    expect(screen.getByTitle("Severity 80%").parentElement?.className).toContain("status-error");

    // < 0.33 → minor (idle grey, no status colour).
    rerender(
      <Incidents
        incidents={[mockIncident({ severity: 0.1 })]}
        createRandom={noop}
        remove={noop}
        onPlace={noop}
      />
    );
    expect(screen.getByTitle("Severity 10%").parentElement?.className).not.toContain("status-");
  });

  it("asks what to create, and creates nothing until told", async () => {
    const createRandom = vi.fn(() => Promise.resolve());
    const onPlace = vi.fn();
    const user = userEvent.setup();
    render(
      <Incidents incidents={[]} createRandom={createRandom} remove={noop} onPlace={onPlace} />
    );
    await user.click(screen.getByRole("button", { name: "Create incident" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Accident30 min",
      "Road closureUntil removed",
      "Construction4 h",
      "DurationBy type",
      "SeverityElevated",
      "Random incident",
    ]);
    expect(createRandom).not.toHaveBeenCalled();
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("places the chosen type on the map", async () => {
    const onPlace = vi.fn();
    const user = userEvent.setup();
    render(<Incidents incidents={[]} createRandom={noop} remove={noop} onPlace={onPlace} />);
    await user.click(screen.getByRole("button", { name: "Create incident" }));
    await user.click(screen.getByRole("menuitem", { name: /^Construction/ }));
    expect(onPlace).toHaveBeenCalledWith("construction");
  });

  it("sets a duration and a severity without closing the menu", async () => {
    const onSettingsChange = vi.fn();
    const user = userEvent.setup();
    render(
      <Incidents
        incidents={[]}
        createRandom={noop}
        remove={noop}
        onPlace={noop}
        onSettingsChange={onSettingsChange}
      />
    );
    await user.click(screen.getByRole("button", { name: "Create incident" }));
    // By keyboard: the menu closes a submenu when the pointer jumps into it
    // without the moves in between, which is all a simulated pointer does.
    const choose = async (submenu: RegExp, name: string) => {
      act(() => screen.getByRole("menuitem", { name: submenu }).focus());
      await user.keyboard("{ArrowRight}");
      const option = await screen.findByRole("menuitemradio", { name });
      act(() => option.focus());
      await user.keyboard("{Enter}");
      expect(option).toBeInTheDocument();
      await user.keyboard("{ArrowLeft}");
    };
    await choose(/^Duration/, "Until removed");
    expect(onSettingsChange).toHaveBeenLastCalledWith({ severity: 0.5, duration: null });
    await choose(/^Duration/, "15 min");
    expect(onSettingsChange).toHaveBeenLastCalledWith({ severity: 0.5, duration: 900_000 });
    await choose(/^Severity/, "Critical");
    expect(onSettingsChange).toHaveBeenLastCalledWith({ severity: 0.8 });
    expect(screen.getByRole("menuitem", { name: /^Accident/ })).toBeInTheDocument();
  });

  it("keeps the random incident, by name", async () => {
    const createRandom = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    render(<Incidents incidents={[]} createRandom={createRandom} remove={noop} onPlace={noop} />);
    await user.click(screen.getByRole("button", { name: "Create incident" }));
    await user.click(screen.getByRole("menuitem", { name: "Random incident" }));
    expect(createRandom).toHaveBeenCalledOnce();
  });

  it("shows an incident on the map when its row is clicked", async () => {
    const original = controlsRef;
    const focusOn = vi.fn();
    setMapControlsRef({ ...original, focusOn });
    const user = userEvent.setup();
    render(
      <Incidents incidents={[mockIncident()]} createRandom={noop} remove={noop} onPlace={noop} />
    );
    await user.click(
      screen.getByRole("button", { name: "Show accident at -1.2860, 36.8170 on the map" })
    );
    expect(focusOn).toHaveBeenCalledWith(36.817, -1.286, 15, expect.anything());
    setMapControlsRef(original);
  });

  it("says in plain words that the simulator does not answer, and tries again", async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(
      <Incidents
        incidents={[]}
        createRandom={noop}
        remove={noop}
        onPlace={noop}
        error="Failed to fetch"
        onRetry={onRetry}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("The simulator does not answer.");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("calls remove when remove button clicked", async () => {
    const remove = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    const incident = mockIncident({ id: "inc-42" });
    render(<Incidents incidents={[incident]} createRandom={noop} remove={remove} onPlace={noop} />);
    await user.click(screen.getByRole("button", { name: "Remove accident at -1.2860, 36.8170" }));
    expect(remove).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith("inc-42");
  });

  it("shows time remaining", () => {
    const incident = mockIncident({ expiresAt: Date.now() + 60000 });
    render(<Incidents incidents={[incident]} createRandom={noop} remove={noop} onPlace={noop} />);
    // 60 seconds from now should display as "1:00" or "0:59" depending on timing
    const timeEl = screen.getByText(/^(1:00|0:59)$/);
    expect(timeEl).toBeInTheDocument();
  });
});

describe("Incidents — auto-generate interval cleanup", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Seed Math.random to get a deterministic interval delay
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Toggle auto-generate switch via userEvent (works with shouldAdvanceTime). */
  async function toggleAutoGenerate() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const toggle = screen.getByRole("switch", {
      name: "Auto-generate incidents",
    });
    await user.click(toggle);
  }

  it("calls createRandom immediately when auto-generate is enabled", async () => {
    const createRandom = vi.fn(() => Promise.resolve());

    render(<Incidents incidents={[]} createRandom={createRandom} remove={noop} onPlace={noop} />);

    await toggleAutoGenerate();

    // createRandom is called immediately when autoGenerate turns on
    expect(createRandom).toHaveBeenCalledOnce();
  });

  it("calls createRandom on interval ticks when auto-generate is enabled", async () => {
    const createRandom = vi.fn(() => Promise.resolve());

    render(<Incidents incidents={[]} createRandom={createRandom} remove={noop} onPlace={noop} />);

    await toggleAutoGenerate();
    expect(createRandom).toHaveBeenCalledTimes(1);

    // With Math.random() = 0.5, interval = 15000 + 0.5 * 15000 = 22500ms
    act(() => {
      vi.advanceTimersByTime(22500);
    });

    expect(createRandom).toHaveBeenCalledTimes(2);

    act(() => {
      vi.advanceTimersByTime(22500);
    });

    expect(createRandom).toHaveBeenCalledTimes(3);
  });

  it("clears interval when auto-generate is toggled off", async () => {
    const createRandom = vi.fn(() => Promise.resolve());

    render(<Incidents incidents={[]} createRandom={createRandom} remove={noop} onPlace={noop} />);

    await toggleAutoGenerate(); // on
    expect(createRandom).toHaveBeenCalledTimes(1);

    await toggleAutoGenerate(); // off

    // Advance time well past the interval — no more calls should happen
    act(() => {
      vi.advanceTimersByTime(60000);
    });

    expect(createRandom).toHaveBeenCalledTimes(1);
  });

  it("clears interval on unmount", async () => {
    const createRandom = vi.fn(() => Promise.resolve());

    const { unmount } = render(
      <Incidents incidents={[]} createRandom={createRandom} remove={noop} onPlace={noop} />
    );

    await toggleAutoGenerate();
    expect(createRandom).toHaveBeenCalledTimes(1);

    unmount();

    act(() => {
      vi.advanceTimersByTime(60000);
    });

    expect(createRandom).toHaveBeenCalledTimes(1);
  });

  it("does not stack intervals on rapid toggling", async () => {
    const createRandom = vi.fn(() => Promise.resolve());

    render(<Incidents incidents={[]} createRandom={createRandom} remove={noop} onPlace={noop} />);

    await toggleAutoGenerate(); // on
    await toggleAutoGenerate(); // off
    await toggleAutoGenerate(); // on — final state: on

    const callsAfterToggles = createRandom.mock.calls.length;
    expect(callsAfterToggles).toBe(2); // two on-toggles

    act(() => {
      vi.advanceTimersByTime(22500);
    });

    // Only 1 additional call from the single active interval
    expect(createRandom).toHaveBeenCalledTimes(callsAfterToggles + 1);
  });

  it("uses latest createRandom ref without restarting the interval", async () => {
    const createRandom1 = vi.fn(() => Promise.resolve());
    const createRandom2 = vi.fn(() => Promise.resolve());

    const { rerender } = render(
      <Incidents incidents={[]} createRandom={createRandom1} remove={noop} onPlace={noop} />
    );

    await toggleAutoGenerate();
    expect(createRandom1).toHaveBeenCalledTimes(1);
    expect(createRandom2).not.toHaveBeenCalled();

    // Swap the createRandom prop — the ref should update without restarting interval
    rerender(
      <Incidents incidents={[]} createRandom={createRandom2} remove={noop} onPlace={noop} />
    );

    act(() => {
      vi.advanceTimersByTime(22500);
    });

    // The interval callback should now call createRandom2 via the ref
    expect(createRandom2).toHaveBeenCalledTimes(1);
    expect(createRandom1).toHaveBeenCalledTimes(1);
  });
});
