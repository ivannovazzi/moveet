import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ConditionsPanel from "./ConditionsPanel";
import type { UseConditions } from "@/hooks/useConditions";
import type { ConditionDTO } from "@moveet/shared-types";
import type { Fleet } from "@/types";

const NOW = Date.now();

function condition(overrides: Partial<ConditionDTO> = {}): ConditionDTO {
  return {
    id: "c1",
    target: { all: true },
    park: {},
    state: "active",
    startsAt: NOW - 1000,
    ...overrides,
  };
}

function api(overrides: Partial<UseConditions> = {}): UseConditions {
  return {
    conditions: [],
    loading: false,
    error: null,
    clock: NOW,
    create: vi.fn().mockResolvedValue(condition({ id: "c9" })),
    remove: vi.fn().mockResolvedValue(true),
    clear: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const VEHICLES = [
  { id: "v1", name: "Unit 1" },
  { id: "v2", name: "Unit 2" },
];
const FLEETS: Fleet[] = [
  { id: "n", name: "North", color: "#f00", source: "local", vehicleIds: ["v1"] },
];

function renderPanel(conditions: UseConditions, selectedVehicleId?: string) {
  render(
    <ConditionsPanel
      conditions={conditions}
      vehicles={VEHICLES}
      fleets={FLEETS}
      selectedVehicleId={selectedVehicleId}
    />
  );
}

describe("ConditionsPanel", () => {
  it("lists live conditions with their phase, target and effects", () => {
    renderPanel(
      api({
        conditions: [
          condition({ id: "c1", label: "Parked: Unit 1", target: { vehicleIds: ["v1"] } }),
          condition({
            id: "c2",
            park: undefined,
            faults: { signal: { lossProbability: 0.35, storeAndForward: true } },
            target: { fleetIds: ["n"], fraction: 0.3 },
            state: "scheduled",
            startsAt: NOW + 60_000,
            durationMs: 300_000,
          }),
          condition({ id: "c3", endsAt: NOW - 1 }),
        ],
      })
    );
    expect(screen.getByText("Parked: Unit 1")).toBeInTheDocument();
    expect(screen.getByText("Weak signal", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText(/fleet North · 30%/)).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("Scheduled")).toBeInTheDocument();
    expect(screen.getByText("Expired")).toBeInTheDocument();
  });

  it("ends one condition, or all of them", async () => {
    const user = userEvent.setup();
    const conditions = api({ conditions: [condition()] });
    renderPanel(conditions);
    await user.click(screen.getByRole("button", { name: "End condition c1" }));
    expect(conditions.remove).toHaveBeenCalledWith("c1");
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(conditions.clear).toHaveBeenCalled();
  });

  it("will not submit without an effect, and says so", () => {
    renderPanel(api());
    const form = screen.getByRole("form", { name: "New condition" });
    expect(within(form).getByRole("button", { name: "Put in force" })).toBeDisabled();
    expect(within(form).getByText("Pick at least one effect")).toBeInTheDocument();
  });

  it("puts a condition in force from target, effects and timing", async () => {
    const user = userEvent.setup();
    const conditions = api();
    renderPanel(conditions, "v2");
    const form = screen.getByRole("form", { name: "New condition" });

    // Targeting vehicles starts from the selected one.
    await user.click(within(form).getByRole("button", { name: "Vehicles" }));
    expect(within(form).getByRole("button", { name: "Unit 2 ×" })).toBeInTheDocument();
    await user.selectOptions(within(form).getByLabelText("Add vehicle to target"), "v1");

    await user.click(within(form).getByRole("button", { name: "Park" }));
    await user.click(within(form).getByRole("button", { name: "GPS drift" }));
    await user.type(within(form).getByLabelText("Delay in seconds"), "30");
    await user.type(within(form).getByLabelText("Duration in minutes"), "5");
    await user.type(within(form).getByLabelText("Condition label"), "Depot hold");
    await user.click(within(form).getByRole("button", { name: "Put in force" }));

    expect(conditions.create).toHaveBeenCalledWith({
      label: "Depot hold",
      target: { vehicleIds: ["v2", "v1"] },
      faults: { gpsDrift: { sigmaMeters: 15, tauSeconds: 30 } },
      park: {},
      delayMs: 30_000,
      durationMs: 300_000,
    });
  });

  it("targets vehicle types and a share of them", async () => {
    const user = userEvent.setup();
    const conditions = api();
    renderPanel(conditions);
    const form = screen.getByRole("form", { name: "New condition" });
    await user.click(within(form).getByRole("button", { name: "Types" }));
    await user.click(within(form).getByRole("button", { name: "truck" }));
    const share = within(form).getByLabelText("Share of matched vehicles in percent");
    await user.clear(share);
    await user.type(share, "25");
    await user.click(within(form).getByRole("button", { name: "Low battery" }));
    await user.click(within(form).getByRole("button", { name: "Put in force" }));
    expect(conditions.create).toHaveBeenCalledWith({
      target: { vehicleTypes: ["truck"], fraction: 0.25 },
      faults: { battery: { initialPercent: 15, drainPercentPerHour: 20, dieAtPercent: 3 } },
    });
  });

  it("shows a load or write failure", () => {
    renderPanel(api({ error: "Failed to load conditions" }));
    expect(screen.getByText("Failed to load conditions")).toBeInTheDocument();
  });
});
