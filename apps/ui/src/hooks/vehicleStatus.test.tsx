import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import VehicleList from "@/Controls/Vehicles";
import FleetPanel, { type FleetPanelProps } from "@/Dock/FleetPanel";
import Inspector from "@/Inspector/Inspector";
import SearchBar from "@/SearchBar";
import { MARK_CONDITION, MARK_PARKED, type VehicleMark } from "@/lib/conditions";
import { createDockProps } from "@/test/dockProps";
import { createVehicle } from "@/test/mocks/types";
import type { ReplayStatus } from "@/types";
import { setStaleSince } from "./staleData";
import {
  resetFleetState,
  setFleetState,
  shownFaults,
  shownSpeed,
  useTrackFleetState,
  useVehicleStatus,
  statusLabel,
  vehicleStatus,
} from "./vehicleStatus";

vi.mock("@/data/useData", async (original) => ({
  ...(await original<typeof import("@/data/useData")>()),
  useRoadsContext: () => ({ roads: [] }),
}));
vi.mock("@/hooks/usePois", () => ({ usePois: () => ({ pois: [] }) }));

afterEach(() =>
  act(() => {
    resetFleetState();
    setStaleSince(null);
  })
);

const NOBODY = new Set<string>();
const van = createVehicle({ id: "v1", name: "Van 1", speed: 42, visible: true });
const truck = createVehicle({
  id: "v2",
  name: "Truck 2",
  speed: 16,
  visible: true,
  faults: { active: ["gps_drift"] },
});

describe("vehicleStatus", () => {
  const running = { paused: false, parked: NOBODY };

  it("goes by the speed while time runs", () => {
    expect(vehicleStatus(van, running, false)).toBe("moving");
    expect(vehicleStatus({ id: "v1", speed: 0 }, running, false)).toBe("idle");
  });

  it("does not call a vehicle moving that creeps up in a queue", () => {
    const creeping = { id: "v1", speed: 0.02, standing: "queue" } as const;
    expect(vehicleStatus(creeping, running, false)).toBe("idle");
  });

  it("calls nothing moving or idle while time stands still", () => {
    expect(vehicleStatus(van, { ...running, paused: true }, false)).toBe("paused");
    expect(vehicleStatus({ id: "v1", speed: 0 }, { ...running, paused: true }, false)).toBe(
      "paused"
    );
  });

  it("says offline of a device that stopped reporting, whatever it said last", () => {
    for (const kind of ["signal_loss", "battery_dead"] as const) {
      const silent = { ...van, faults: { active: [kind] } };
      expect(vehicleStatus(silent, { paused: true, parked: new Set(["v1"]) }, false)).toBe(
        "offline"
      );
      expect(vehicleStatus(silent, running, true)).toBe("unknown");
    }
    expect(vehicleStatus(truck, running, false)).toBe("moving");
    expect(shownSpeed(42, "offline")).toBeNull();
  });

  it("says parked before anything about motion, and nothing at all about old data", () => {
    const parked = { paused: true, parked: new Set(["v1"]) };
    expect(vehicleStatus(van, parked, false)).toBe("parked");
    expect(vehicleStatus(van, parked, true)).toBe("unknown");
  });
});

describe("statusLabel", () => {
  it("says why an idle vehicle stands, and only then", () => {
    expect(statusLabel({ standing: "signal" }, "idle")).toBe("At a signal");
    expect(statusLabel({}, "idle")).toBe("Idle");
    expect(statusLabel({ standing: "signal" }, "paused")).toBe("Paused");
  });
});

describe("shownFaults", () => {
  it("drops the drift of a parked vehicle, and only that", () => {
    const faults = { active: ["gps_drift" as const, "battery_dead" as const] };
    expect(shownFaults(faults, "parked")?.active).toEqual(["battery_dead"]);
    expect(shownFaults(faults, "idle")).toBe(faults);
  });
});

describe("useTrackFleetState", () => {
  const live: ReplayStatus = { mode: "live" };
  const marks = new Map<string, VehicleMark>([
    ["v1", MARK_CONDITION],
    ["v2", MARK_PARKED],
  ]);

  function track(running: boolean, replay: ReplayStatus) {
    const tracker = renderHook((props) => useTrackFleetState(props.running, props.replay, marks), {
      initialProps: { running, replay },
    });
    const reader = renderHook(() => useVehicleStatus());
    return { tracker, reader, of: (vehicle: typeof van) => reader.result.current(vehicle) };
  }

  it("follows the simulation when it is live", () => {
    const { tracker, of } = track(false, live);
    expect(of(van)).toBe("paused");
    expect(of(truck)).toBe("parked");
    tracker.rerender({ running: true, replay: live });
    expect(of(van)).toBe("moving");
  });

  it("follows the replay when there is one, whatever the simulation does", () => {
    const { tracker, of } = track(false, { mode: "replay", paused: false });
    expect(of(van)).toBe("moving");
    // The condition holds the live vehicle, not the recorded one.
    expect(of(truck)).toBe("moving");
    tracker.rerender({ running: true, replay: { mode: "replay", paused: true } });
    expect(of(van)).toBe("paused");
  });

  it("does not wake its readers for a replay's progress", () => {
    const { tracker, reader } = track(true, { mode: "replay", paused: false, currentTime: 1 });
    const before = reader.result.current;
    tracker.rerender({ running: true, replay: { mode: "replay", paused: false, currentTime: 2 } });
    expect(reader.result.current).toBe(before);
  });
});

describe("the same status on every surface", () => {
  const noop = () => {};
  const list = () => (
    <VehicleList
      filter=""
      vehicles={[truck]}
      maxSpeed={60}
      vehicleFleetMap={new Map()}
      onFilterChange={noop}
      onSelectVehicle={noop}
      onHoverVehicle={noop}
      onUnhoverVehicle={noop}
    />
  );

  it.each([
    ["the list", list],
    ["Inspect", () => <Inspector vehicle={truck} />],
  ])("reads paused, then parked without a fault badge, in %s", (_, surface) => {
    setFleetState({ paused: true, parked: NOBODY });
    render(surface());
    expect(screen.getByText("Paused")).toBeInTheDocument();
    expect(screen.getByText("drift")).toBeInTheDocument();

    act(() => setFleetState({ paused: false, parked: new Set(["v2"]) }));
    expect(screen.getByText("Parked")).toBeInTheDocument();
    expect(screen.queryByText("drift")).not.toBeInTheDocument();
    // The last sample had it at 16 km/h.
    expect(screen.queryByText(/^16/)).not.toBeInTheDocument();
  });

  it("counts no paused vehicle as moving, and counts the parked ones", () => {
    setFleetState({ paused: true, parked: new Set(["v2"]) });
    const props = createDockProps({ vehicles: [van, truck] }) as unknown as FleetPanelProps;
    render(<FleetPanel {...props} tab="groups" />);
    expect(screen.queryByText("moving")).not.toBeInTheDocument();
    expect(screen.getByText("paused")).toHaveTextContent("1 paused");
    expect(screen.getByText("idle")).toHaveTextContent("0 idle");
    expect(screen.getByText("parked")).toHaveTextContent("1 parked");
  });

  it("takes the green dot off a paused vehicle in the search results", () => {
    render(
      <SearchBar
        selectedItem={null}
        onDestinationClick={noop}
        onItemSelect={noop}
        onItemUnselect={noop}
        vehicles={[van]}
        onSelectVehicle={noop}
      />
    );
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "van" } });
    const dot = () => screen.getByRole("option").querySelector("span > span")?.className;
    expect(dot()).toContain("bg-status-ok");
    act(() => setFleetState({ paused: true, parked: NOBODY }));
    expect(dot()).not.toContain("bg-status-ok");
  });
});
