import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import VehicleConditions, { type VehicleConditionsProps } from "./VehicleConditions";
import type { ConditionDTO } from "@moveet/shared-types";

const NOW = Date.now();

function condition(overrides: Partial<ConditionDTO> = {}): ConditionDTO {
  return {
    id: "c1",
    target: { vehicleIds: ["7"] },
    park: {},
    state: "active",
    startsAt: NOW - 1000,
    ...overrides,
  };
}

function props(overrides: Partial<VehicleConditionsProps> = {}): VehicleConditionsProps {
  return {
    vehicleId: "7",
    conditions: [],
    parked: false,
    onJob: false,
    relocating: false,
    relocateError: null,
    onPark: vi.fn(),
    onResume: vi.fn(),
    onRemove: vi.fn(),
    onRelocate: vi.fn(),
    onCancelRelocate: vi.fn(),
    onDismissError: vi.fn(),
    ...overrides,
  };
}

describe("VehicleConditions", () => {
  it("parks here until resumed, or for a chosen time", async () => {
    const user = userEvent.setup();
    const p = props();
    render(<VehicleConditions {...p} />);
    expect(screen.getByText("No conditions on this vehicle")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Park here" }));
    expect(p.onPark).toHaveBeenLastCalledWith(undefined);
    await user.selectOptions(screen.getByLabelText("Park duration"), "15 min");
    await user.click(screen.getByRole("button", { name: "Park here" }));
    expect(p.onPark).toHaveBeenLastCalledWith(15 * 60_000);
  });

  it("resumes a vehicle parked on its own, but not by a shared condition", async () => {
    const user = userEvent.setup();
    const own = props({ parked: true, conditions: [condition()] });
    const { unmount } = render(<VehicleConditions {...own} />);
    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect(own.onResume).toHaveBeenCalled();
    unmount();

    render(
      <VehicleConditions
        {...props({ parked: true, conditions: [condition({ target: { all: true } })] })}
      />
    );
    expect(screen.getByRole("button", { name: "Resume" })).toBeDisabled();
    expect(screen.getByText("shared")).toBeInTheDocument();
    // A shared condition cannot be ended from one vehicle's card.
    expect(screen.queryByRole("button", { name: "End condition c1" })).not.toBeInTheDocument();
  });

  it("ends a condition that holds only this vehicle", async () => {
    const user = userEvent.setup();
    const p = props({
      conditions: [
        condition({
          id: "c5",
          park: undefined,
          faults: { gpsDrift: { sigmaMeters: 8, tauSeconds: 30 } },
          endsAt: NOW + 60_000,
        }),
      ],
    });
    render(<VehicleConditions {...p} />);
    expect(screen.getByText("GPS drift")).toBeInTheDocument();
    expect(screen.getByText(/left/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "End condition c5" }));
    expect(p.onRemove).toHaveBeenCalledWith("c5");
  });

  it("starts a relocation and offers to cancel it", async () => {
    const user = userEvent.setup();
    const p = props();
    const { rerender } = render(<VehicleConditions {...p} />);
    await user.click(screen.getByRole("button", { name: "Relocate" }));
    expect(p.onRelocate).toHaveBeenCalled();

    rerender(<VehicleConditions {...p} relocating />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Click the map where this vehicle should be"
    );
    await user.click(screen.getByRole("button", { name: "Cancel relocate" }));
    expect(p.onCancelRelocate).toHaveBeenCalled();
  });

  it("will not relocate a vehicle on a job", () => {
    render(<VehicleConditions {...props({ onJob: true })} />);
    const button = screen.getByRole("button", { name: "Relocate" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "On a job: cancel the job before relocating");
  });

  it("shows why a relocation was refused, verbatim, until dismissed", async () => {
    const user = userEvent.setup();
    const p = props({ relocateError: 'Vehicle "7" is on a job; cancel it first' });
    render(<VehicleConditions {...p} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      'Relocate refused. Vehicle "7" is on a job; cancel it first'
    );
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(p.onDismissError).toHaveBeenCalled();
  });
});
