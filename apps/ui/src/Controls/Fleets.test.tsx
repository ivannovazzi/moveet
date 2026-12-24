import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Fleets from "./Fleets";
import type { Fleet, Vehicle } from "@/types";

const mockFleet = (overrides?: Partial<Fleet>): Fleet => ({
  id: "fleet-1",
  name: "Fleet Alpha",
  color: "#ff0000",
  vehicleIds: ["v1", "v2"],
  source: "local",
  ...overrides,
});

const mockVehicle = (overrides?: Partial<Vehicle>): Vehicle => ({
  id: "v1",
  name: "Vehicle 1",
  speed: 30,
  position: [36.8, -1.3],
  heading: 0,
  status: "moving",
  visible: true,
  selected: false,
  hovered: false,
  ...overrides,
});

const noop = vi.fn(() => Promise.resolve());

const defaultProps = {
  fleets: [] as Fleet[],
  vehicles: [] as Vehicle[],
  onCreateFleet: noop,
  onDeleteFleet: noop,
  onAssignVehicle: noop,
  onUnassignVehicle: noop,
};

describe("Fleets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders header with title", () => {
    render(<Fleets {...defaultProps} />);
    expect(screen.getByRole("heading", { name: "Fleets" })).toBeInTheDocument();
  });

  it("shows empty state when no fleets", () => {
    render(<Fleets {...defaultProps} />);
    expect(screen.getByText("No fleets defined")).toBeInTheDocument();
  });

  it("renders fleet items", () => {
    const fleets = [
      mockFleet({ id: "f1", name: "Alpha", vehicleIds: ["v1", "v2"] }),
      mockFleet({ id: "f2", name: "Bravo", vehicleIds: ["v3"] }),
    ];
    render(<Fleets {...defaultProps} fleets={fleets} />);
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Bravo")).toBeInTheDocument();
    expect(screen.getByText("2 fleet groups available")).toBeInTheDocument();
    expect(screen.getAllByText("2")).toHaveLength(2);
    expect(screen.getByText("1")).toBeInTheDocument();
  });

  it("shows delete button for local fleets", () => {
    const fleets = [mockFleet({ source: "local" })];
    render(<Fleets {...defaultProps} fleets={fleets} />);
    expect(screen.getByRole("button", { name: "Delete fleet Fleet Alpha" })).toBeInTheDocument();
  });

  it("shows an External tag for external fleets", () => {
    const fleets = [mockFleet({ source: "external" })];
    render(<Fleets {...defaultProps} fleets={fleets} />);
    expect(screen.getByText("External")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete fleet/ })).not.toBeInTheDocument();
  });

  it("calls onDeleteFleet when delete clicked", async () => {
    const onDelete = vi.fn(() => Promise.resolve());
    const fleets = [mockFleet({ id: "fleet-42" })];
    render(<Fleets {...defaultProps} fleets={fleets} onDeleteFleet={onDelete} />);

    await userEvent.click(screen.getByRole("button", { name: "Delete fleet Fleet Alpha" }));
    expect(onDelete).toHaveBeenCalledWith("fleet-42");
  });

  it("shows input when New fleet clicked", async () => {
    render(<Fleets {...defaultProps} />);

    await userEvent.click(screen.getByRole("button", { name: "New fleet" }));
    expect(screen.getByPlaceholderText("Name, then Enter")).toBeInTheDocument();
  });

  it("calls onCreateFleet on Enter", async () => {
    const onCreate = vi.fn(() => Promise.resolve());
    render(<Fleets {...defaultProps} onCreateFleet={onCreate} />);

    await userEvent.click(screen.getByRole("button", { name: "New fleet" }));
    const input = screen.getByPlaceholderText("Name, then Enter");
    await userEvent.type(input, "Alpha{Enter}");
    expect(onCreate).toHaveBeenCalledWith("Alpha");
  });

  it("hides input on Escape", async () => {
    render(<Fleets {...defaultProps} />);

    await userEvent.click(screen.getByRole("button", { name: "New fleet" }));
    const input = screen.getByPlaceholderText("Name, then Enter");
    expect(input).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByPlaceholderText("Name, then Enter")).not.toBeInTheDocument();
  });

  it("hides New fleet button when 10 fleets exist", () => {
    const fleets = Array.from({ length: 10 }, (_, i) =>
      mockFleet({ id: `fleet-${i}`, name: `Fleet ${i}` })
    );
    render(<Fleets {...defaultProps} fleets={fleets} />);
    expect(screen.queryByRole("button", { name: "New fleet" })).not.toBeInTheDocument();
  });

  // ─── Vehicle assignment tests ──────────────────────────────────────

  it("expands fleet to show vehicle assignment when clicked", async () => {
    const fleets = [mockFleet({ id: "f1", name: "Alpha", vehicleIds: [] })];
    const vehicles = [mockVehicle({ id: "v1", name: "Vehicle 1" })];
    render(<Fleets {...defaultProps} fleets={fleets} vehicles={vehicles} />);

    // Click the fleet row to expand
    await userEvent.click(screen.getByLabelText("Alpha, 0 vehicles"));

    // Should show the add vehicles section
    expect(screen.getByText("Add vehicles")).toBeInTheDocument();
    expect(screen.getByText("Vehicle 1")).toBeInTheDocument();
  });

  it("shows assigned vehicles in expanded fleet", async () => {
    const fleets = [mockFleet({ id: "f1", name: "Alpha", vehicleIds: ["v1"] })];
    const vehicles = [mockVehicle({ id: "v1", name: "Vehicle 1" })];
    render(<Fleets {...defaultProps} fleets={fleets} vehicles={vehicles} />);

    await userEvent.click(screen.getByLabelText("Alpha, 1 vehicle"));

    expect(screen.getByText("Assigned")).toBeInTheDocument();
    expect(screen.getByLabelText("Remove Vehicle 1")).toBeInTheDocument();
  });

  it("calls onAssignVehicle when add button clicked", async () => {
    const onAssign = vi.fn(() => Promise.resolve());
    const fleets = [mockFleet({ id: "f1", name: "Alpha", vehicleIds: [] })];
    const vehicles = [mockVehicle({ id: "v1", name: "Vehicle 1" })];
    render(
      <Fleets {...defaultProps} fleets={fleets} vehicles={vehicles} onAssignVehicle={onAssign} />
    );

    await userEvent.click(screen.getByLabelText("Alpha, 0 vehicles"));
    await userEvent.click(screen.getByLabelText("Add Vehicle 1"));

    expect(onAssign).toHaveBeenCalledWith("f1", ["v1"]);
  });

  describe("adding several vehicles", () => {
    const vehicles = [
      mockVehicle({ id: "c1", name: "Car 1", type: "car" }),
      mockVehicle({ id: "c2", name: "Car 2", type: "car" }),
      mockVehicle({ id: "t1", name: "Truck 1", type: "truck" }),
    ];

    async function open(overrides = {}) {
      const onAssign = vi.fn(() => Promise.resolve());
      render(
        <Fleets
          {...defaultProps}
          fleets={[mockFleet({ id: "f1", name: "Alpha", vehicleIds: [] })]}
          vehicles={vehicles}
          onAssignVehicle={onAssign}
          {...overrides}
        />
      );
      await userEvent.click(screen.getByLabelText("Alpha, 0 vehicles"));
      return onAssign;
    }

    it("adds the ticked ones in one go", async () => {
      const onAssign = await open();
      await userEvent.click(screen.getByRole("checkbox", { name: "Car 1" }));
      await userEvent.click(screen.getByRole("checkbox", { name: "Truck 1" }));
      await userEvent.click(screen.getByRole("button", { name: "Add 2 vehicles" }));
      expect(onAssign).toHaveBeenCalledExactlyOnceWith("f1", ["c1", "t1"]);
      expect(screen.getByRole("checkbox", { name: "Car 1" })).not.toBeChecked();
    });

    it("adds every vehicle of a type", async () => {
      const onAssign = await open();
      await userEvent.click(screen.getByRole("button", { name: "car 2" }));
      expect(screen.queryByRole("checkbox", { name: "Truck 1" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("checkbox", { name: "Select all 2" }));
      await userEvent.click(screen.getByRole("button", { name: "Add 2 vehicles" }));
      expect(onAssign).toHaveBeenCalledExactlyOnceWith("f1", ["c1", "c2"]);
    });

    it("never adds one that has gone out of the list since it was ticked", async () => {
      const onAssign = await open();
      await userEvent.click(screen.getByRole("checkbox", { name: "Truck 1" }));
      await userEvent.click(screen.getByRole("button", { name: "car 2" }));
      expect(screen.getByRole("button", { name: "Add ticked" })).toBeDisabled();
      expect(onAssign).not.toHaveBeenCalled();
    });

    it("draws a long list in part, and says so", async () => {
      await open({
        vehicles: Array.from({ length: 250 }, (_, i) =>
          mockVehicle({ id: `x${i}`, name: `X ${i}` })
        ),
      });
      expect(screen.getAllByText(/^X \d+$/)).toHaveLength(200);
      expect(screen.getByText("Showing 200 of 250. Filter to see the rest.")).toBeInTheDocument();
    });
  });

  it("calls onUnassignVehicle when remove button clicked", async () => {
    const onUnassign = vi.fn(() => Promise.resolve());
    const fleets = [mockFleet({ id: "f1", name: "Alpha", vehicleIds: ["v1"] })];
    const vehicles = [mockVehicle({ id: "v1", name: "Vehicle 1" })];
    render(
      <Fleets
        {...defaultProps}
        fleets={fleets}
        vehicles={vehicles}
        onUnassignVehicle={onUnassign}
      />
    );

    await userEvent.click(screen.getByLabelText("Alpha, 1 vehicle"));
    await userEvent.click(screen.getByLabelText("Remove Vehicle 1"));

    expect(onUnassign).toHaveBeenCalledWith("f1", "v1");
  });

  it("hides already-assigned vehicles from unassigned list", async () => {
    const fleets = [mockFleet({ id: "f1", name: "Alpha", vehicleIds: ["v1"] })];
    const vehicles = [
      mockVehicle({ id: "v1", name: "Vehicle 1" }),
      mockVehicle({ id: "v2", name: "Vehicle 2" }),
    ];
    render(<Fleets {...defaultProps} fleets={fleets} vehicles={vehicles} />);

    await userEvent.click(screen.getByLabelText("Alpha, 1 vehicle"));

    // v1 is assigned, so "Add Vehicle 1" should not exist, only "Add Vehicle 2"
    expect(screen.queryByLabelText("Add Vehicle 1")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Add Vehicle 2")).toBeInTheDocument();
  });

  it("collapses fleet on second click", async () => {
    const fleets = [mockFleet({ id: "f1", name: "Alpha", vehicleIds: [] })];
    const vehicles = [mockVehicle({ id: "v1", name: "Vehicle 1" })];
    render(<Fleets {...defaultProps} fleets={fleets} vehicles={vehicles} />);

    const fleetButton = screen.getByLabelText("Alpha, 0 vehicles");
    await userEvent.click(fleetButton);
    expect(screen.getByText("Add vehicles")).toBeInTheDocument();

    await userEvent.click(fleetButton);
    expect(screen.queryByText("Add vehicles")).not.toBeInTheDocument();
  });
});
