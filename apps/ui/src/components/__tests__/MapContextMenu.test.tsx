import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import MapContextMenu from "../MapContextMenu";
import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { DispatchState } from "@/hooks/useDispatchState";

function defaultProps(
  overrides: Partial<React.ComponentProps<typeof MapContextMenu>> = {}
): React.ComponentProps<typeof MapContextMenu> {
  return {
    state: DispatchState.BROWSE,
    onFindRoad: vi.fn(),
    onSendVehicle: vi.fn(),
    onSendAll: vi.fn(),
    onAddWaypoint: vi.fn(),
    vehicleCount: 20,
    hasDispatchSelection: false,
    ...overrides,
  };
}

// MapContextMenu emits Radix menu items, which require a DropdownMenu context.
function renderMenu(overrides: Partial<React.ComponentProps<typeof MapContextMenu>> = {}) {
  return render(
    <DropdownMenu open modal={false}>
      <DropdownMenuContent>
        <MapContextMenu {...defaultProps(overrides)} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function itemFor(text: string) {
  return screen.getByText(text).closest("[role='menuitem']");
}

describe("MapContextMenu", () => {
  it("BROWSE: shows nearest-road, send-vehicle, send-all and a create-incident submenu", () => {
    renderMenu({ selectedVehicleName: "Truck-1" });
    expect(screen.getByText("Nearest road")).toBeInTheDocument();
    expect(screen.getByText("Send Truck-1 here")).toBeInTheDocument();
    expect(screen.getByText("Send all 20 vehicles here…")).toBeInTheDocument();
    expect(screen.getByText("Create incident")).toBeInTheDocument();
  });

  it("BROWSE: send-vehicle is disabled and says why without a selected vehicle", () => {
    const { unmount } = renderMenu();
    expect(itemFor("Select a vehicle to send it here")).toHaveAttribute("data-disabled");
    unmount();

    renderMenu({ selectedVehicleName: "Truck-1" });
    expect(itemFor("Send Truck-1 here")).not.toHaveAttribute("data-disabled");
  });

  it("BROWSE: sending one vehicle and sending the fleet are separate actions", async () => {
    const user = userEvent.setup();
    const onSendVehicle = vi.fn();
    const onSendAll = vi.fn();
    const { unmount } = renderMenu({ selectedVehicleName: "Truck-1", onSendVehicle, onSendAll });
    await user.click(screen.getByText("Send Truck-1 here"));
    expect(onSendVehicle).toHaveBeenCalledOnce();
    expect(onSendAll).not.toHaveBeenCalled();
    unmount();

    renderMenu({ onSendVehicle, onSendAll });
    await user.click(screen.getByText("Send all 20 vehicles here…"));
    expect(onSendAll).toHaveBeenCalledOnce();
    expect(onSendVehicle).toHaveBeenCalledOnce();
  });

  it("BROWSE: offers no send-all for a fleet of one", () => {
    renderMenu({ vehicleCount: 1 });
    expect(screen.queryByText(/^Send all/)).not.toBeInTheDocument();
  });

  it("SELECT: shows only nearest-road", () => {
    renderMenu({ state: DispatchState.SELECT });
    expect(screen.getByText("Nearest road")).toBeInTheDocument();
    expect(screen.queryByText(/^Send all/)).not.toBeInTheDocument();
    expect(screen.queryByText("Select a vehicle to send it here")).not.toBeInTheDocument();
    expect(screen.queryByText("Add waypoint here")).not.toBeInTheDocument();
  });

  it("ROUTE with dispatch selection: add-waypoint is enabled", () => {
    renderMenu({ state: DispatchState.ROUTE, hasDispatchSelection: true });
    expect(screen.getByText("Nearest road")).toBeInTheDocument();
    expect(itemFor("Add waypoint here")).not.toHaveAttribute("data-disabled");
  });

  it("ROUTE without dispatch selection: add-waypoint is shown but disabled", () => {
    renderMenu({ state: DispatchState.ROUTE, hasDispatchSelection: false });
    expect(screen.getByText("Nearest road")).toBeInTheDocument();
    expect(itemFor("Add waypoint here")).toHaveAttribute("data-disabled");
  });

  it("DISPATCH: shows only nearest-road", () => {
    renderMenu({ state: DispatchState.DISPATCH });
    expect(screen.getByText("Nearest road")).toBeInTheDocument();
    expect(screen.queryByText(/^Send all/)).not.toBeInTheDocument();
    expect(screen.queryByText("Add waypoint here")).not.toBeInTheDocument();
  });

  it("RESULTS: shows only nearest-road", () => {
    renderMenu({ state: DispatchState.RESULTS });
    expect(screen.getByText("Nearest road")).toBeInTheDocument();
    expect(screen.queryByText(/^Send all/)).not.toBeInTheDocument();
    expect(screen.queryByText("Add waypoint here")).not.toBeInTheDocument();
  });
});
