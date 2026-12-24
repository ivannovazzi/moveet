import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import StartPointsPanel from "./StartPointsPanel";
import type { UseStartPoints } from "@/hooks/useStartPoints";

function startPoints(overrides: Partial<UseStartPoints> = {}): UseStartPoints {
  return {
    saved: [],
    draft: [],
    selectedKey: null,
    dirty: false,
    loading: false,
    saving: false,
    error: null,
    add: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    select: vi.fn(),
    save: vi.fn().mockResolvedValue(true),
    revert: vi.fn(),
    ...overrides,
  };
}

function pick() {
  return { purpose: null, start: vi.fn(), cancel: vi.fn() };
}

const VEHICLES = [{ id: "7", name: "Unit 7" }];

describe("StartPointsPanel", () => {
  it("explains the random default and starts a placement on the map", async () => {
    const user = userEvent.setup();
    const p = pick();
    render(<StartPointsPanel startPoints={startPoints()} pick={p} vehicles={VEHICLES} />);
    expect(screen.getByText(/vehicles spawn at random/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add on map" }));
    expect(p.start).toHaveBeenCalledWith({ kind: "start-point" });
  });

  it("offers Cancel while a placement waits for its click", () => {
    render(
      <StartPointsPanel
        startPoints={startPoints()}
        pick={{ ...pick(), purpose: { kind: "start-point" } }}
        vehicles={VEHICLES}
      />
    );
    expect(screen.getByRole("status")).toHaveTextContent("Click the map to place the start point");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("summarises each point and edits the selected one", async () => {
    const user = userEvent.setup();
    const sp = startPoints({
      draft: [
        { key: "a", vehicleIds: ["7"], position: [-1.29, 36.82], spreadMeters: 150, heading: 90 },
        { key: "b", all: true, position: [-1.3, 36.8], destination: [-1.28, 36.83] },
      ],
      selectedKey: "a",
      dirty: true,
    });
    const p = pick();
    render(<StartPointsPanel startPoints={sp} pick={p} vehicles={VEHICLES} />);

    expect(screen.getByText("Unit 7")).toBeInTheDocument();
    expect(screen.getByText(/±150m · 90°/)).toBeInTheDocument();
    expect(screen.getByText(/→ destination/)).toBeInTheDocument();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Heading in degrees"), "5");
    expect(sp.update).toHaveBeenLastCalledWith("a", { heading: 905 });

    await user.click(screen.getByRole("button", { name: "Move on map" }));
    expect(p.start).toHaveBeenCalledWith({ kind: "start-point-move", key: "a" });
    await user.click(screen.getByRole("button", { name: "Set on map" }));
    expect(p.start).toHaveBeenCalledWith({ kind: "start-destination", key: "a" });

    await user.click(screen.getByRole("button", { name: "Types" }));
    expect(sp.update).toHaveBeenLastCalledWith("a", {
      all: undefined,
      vehicleTypes: ["car"],
      vehicleIds: undefined,
    });

    await user.click(screen.getByRole("button", { name: "Remove start point" }));
    expect(sp.remove).toHaveBeenCalledWith("a");

    await user.click(screen.getByRole("button", { name: "Edit start point 2" }));
    expect(sp.select).toHaveBeenCalledWith("b");
  });

  it("saves and reverts only when something changed", async () => {
    const user = userEvent.setup();
    const clean = startPoints();
    const { unmount } = render(
      <StartPointsPanel startPoints={clean} pick={pick()} vehicles={VEHICLES} />
    );
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    unmount();

    const dirty = startPoints({ dirty: true, draft: [{ key: "a", all: true, position: [0, 0] }] });
    render(<StartPointsPanel startPoints={dirty} pick={pick()} vehicles={VEHICLES} />);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(dirty.save).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Revert" }));
    expect(dirty.revert).toHaveBeenCalled();
  });

  it("shows the simulator's reason for a refused save", () => {
    render(
      <StartPointsPanel
        startPoints={startPoints({
          error: "Validation failed: startPoints.0.position: outside the road network bounds",
        })}
        pick={pick()}
        vehicles={VEHICLES}
      />
    );
    expect(
      screen.getByText(/startPoints.0.position: outside the road network bounds/)
    ).toBeInTheDocument();
  });
});
