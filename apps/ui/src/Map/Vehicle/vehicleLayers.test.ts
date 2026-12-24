import { describe, expect, it } from "vitest";
import { isVehicleLayer } from "./vehicleLayers";

describe("isVehicleLayer", () => {
  it("knows vehicles as sprites and as meshes, so both get the map's tooltip", () => {
    expect(isVehicleLayer("vehicles")).toBe(true);
    expect(isVehicleLayer("vehicles-mesh-bus")).toBe(true);
  });

  it("leaves everything else alone", () => {
    for (const id of ["vehicle-highlight-ring", "vehicle-density", "roads", undefined]) {
      expect(isVehicleLayer(id)).toBe(false);
    }
  });
});
