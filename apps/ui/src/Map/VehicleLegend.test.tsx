import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Fleet, Vehicle, VehicleType } from "@/types";
import VehicleLegend from "./VehicleLegend";
import { densityGate } from "./Vehicle/densityGate";

const CROWD = { vehicles: 3000, perSpot: 9 };
const vehicle = (id: string, type: VehicleType) => ({ id, type }) as Vehicle;
const FLEET_OF = [vehicle("a", "car"), vehicle("b", "truck"), vehicle("c", "ambulance")];

function renderLegend({
  fleets = new Map<string, Fleet>(),
  hidden = new Set<VehicleType>(),
  vehicles = FLEET_OF,
} = {}) {
  return render(
    <VehicleLegend vehicles={vehicles} vehicleFleetMap={fleets} hiddenVehicleTypes={hidden} />
  );
}
const names = () => screen.getAllByRole("listitem").map((item) => item.textContent);
const swatch = (name: string) => {
  const item = within(screen.getByTestId("vehicle-legend")).getByText(name);
  return item.querySelector("svg") as SVGElement;
};

afterEach(() => {
  densityGate.setCovered(false);
  act(() => densityGate.reset());
});

describe("VehicleLegend", () => {
  it("names every type that is on the map, each with a shape and a colour of its own", () => {
    renderLegend();
    expect(names()).toEqual(["Car", "Truck", "Ambulance"]);
    const looks = ["Car", "Truck", "Ambulance"].map(swatch);
    expect(new Set(looks.map((svg) => svg.getAttribute("fill"))).size).toBe(3);
    expect(new Set(looks.map((svg) => svg.querySelector("path")?.getAttribute("d"))).size).toBe(3);
  });

  it("leaves out a type that is filtered away, and itself when nothing is left", () => {
    const { unmount } = renderLegend({ hidden: new Set(["truck"]) });
    expect(names()).toEqual(["Car", "Ambulance"]);
    unmount();
    renderLegend({ vehicles: [] });
    expect(screen.queryByTestId("vehicle-legend")).toBeNull();
  });

  it("claims no colour for a type that only wears those of its fleets", () => {
    renderLegend({ fleets: new Map([["b", { id: "f", color: "#123456" } as Fleet]]) });
    expect(swatch("Truck")).toHaveAttribute("fill", "var(--color-vehicle-fill)");
    expect(swatch("Ambulance")).toHaveAttribute("fill", "var(--color-vehicle-ambulance)");
  });

  it("makes way for the density view and comes back after it", () => {
    renderLegend();
    densityGate.setCovered(true);
    act(() => void densityGate.update(true, 10, 3000, CROWD));
    expect(screen.queryByTestId("vehicle-legend")).toBeNull();
    act(() => void densityGate.update(true, 17, 3000, CROWD));
    expect(screen.getByTestId("vehicle-legend")).toBeInTheDocument();
  });
});
