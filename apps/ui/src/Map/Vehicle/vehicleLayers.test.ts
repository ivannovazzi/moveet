import { describe, expect, it } from "vitest";
import { highlightLayers, isVehicleLayer, resolveMarkColors } from "./vehicleLayers";

describe("isVehicleLayer", () => {
  it("knows vehicles as dots, sprites and meshes, so all get the map's tooltip", () => {
    expect(isVehicleLayer("vehicles-dots")).toBe(true);
    expect(isVehicleLayer("vehicles")).toBe(true);
    expect(isVehicleLayer("vehicles-mesh-bus")).toBe(true);
  });

  it("leaves everything else alone", () => {
    for (const id of ["vehicle-highlight-ring", "vehicle-density", "roads", undefined]) {
      expect(isVehicleLayer(id)).toBe(false);
    }
  });
});

describe("highlightLayers", () => {
  const vehicle = { id: "v1", position: [0, 0] as [number, number], mark: 0 as const };
  const draw = (size: number, isSelected: boolean) => {
    const datum = { ...vehicle, size, isSelected, isHovered: !isSelected };
    const [halo, ring] = highlightLayers([datum], resolveMarkColors());
    const radius = (ring.props as unknown as { getRadius: (d: typeof datum) => number }).getRadius;
    return { halo, ring, radius: radius(datum) };
  };

  it("draws the ring clear of the vehicle, whatever its size", () => {
    for (const size of [7, 14, 40, 120]) {
      expect(draw(size, true).radius).toBeGreaterThan(size / 2);
    }
    expect(draw(120, true).radius).toBeGreaterThan(draw(40, true).radius);
  });

  it("gives only a selected vehicle a halo", () => {
    expect(draw(14, true).halo.props.data).toHaveLength(1);
    expect(draw(14, false).halo.props.data).toHaveLength(0);
  });

  it("has no transitions, which a vehicle on the move would start over every frame", () => {
    const { halo, ring } = draw(14, true);
    expect(halo.props.transitions ?? null).toBeNull();
    expect(ring.props.transitions ?? null).toBeNull();
  });
});
