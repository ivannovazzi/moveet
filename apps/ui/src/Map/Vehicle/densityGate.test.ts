import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { densityGate, useAutoDensity, useDensityTooClose } from "./densityGate";
import {
  AUTO_DENSITY_ENTER_PER_SPOT,
  AUTO_DENSITY_ENTER_VEHICLES,
  AUTO_DENSITY_ENTER_ZOOM,
  AUTO_DENSITY_LEAVE_PER_SPOT,
  AUTO_DENSITY_LEAVE_VEHICLES,
  AUTO_DENSITY_LEAVE_ZOOM,
  DENSITY_MIN_VEHICLES,
  DENSITY_ZOOM_THRESHOLD,
  nextAutoDensity,
} from "./densityView";

const FAR = AUTO_DENSITY_ENTER_ZOOM - 1;
const MANY = AUTO_DENSITY_ENTER_VEHICLES;
const PILED = AUTO_DENSITY_ENTER_PER_SPOT;
const CROWD = { vehicles: MANY, perSpot: PILED };

afterEach(() => {
  densityGate.setCovered(false);
  densityGate.reset();
});

describe("nextAutoDensity", () => {
  it("comes on for a large fleet piled up on screen, and only then", () => {
    expect(nextAutoDensity(false, FAR, CROWD)).toBe(true);
    expect(nextAutoDensity(false, AUTO_DENSITY_ENTER_ZOOM, CROWD)).toBe(false);
    expect(nextAutoDensity(false, FAR, { ...CROWD, vehicles: MANY - 1 })).toBe(false);
    expect(nextAutoDensity(false, FAR, { ...CROWD, perSpot: PILED - 0.1 })).toBe(false);
  });

  it("comes on over the bundled demo map at the zoom it opens at", () => {
    // Measured there at 1440x900: 5,000 vehicles are 5.5 to a spot, 1,000 are 1.9.
    expect(nextAutoDensity(false, 13.98, { vehicles: 5000, perSpot: 5.5 })).toBe(true);
    expect(nextAutoDensity(false, 13.98, { vehicles: 1000, perSpot: 1.9 })).toBe(false);
  });

  it("stays put between the thresholds, whichever way it is", () => {
    const zoom = (AUTO_DENSITY_ENTER_ZOOM + AUTO_DENSITY_LEAVE_ZOOM) / 2;
    const vehicles = (AUTO_DENSITY_ENTER_VEHICLES + AUTO_DENSITY_LEAVE_VEHICLES) / 2;
    const perSpot = (AUTO_DENSITY_ENTER_PER_SPOT + AUTO_DENSITY_LEAVE_PER_SPOT) / 2;
    for (const on of [true, false]) {
      expect(nextAutoDensity(on, zoom, CROWD)).toBe(on);
      expect(nextAutoDensity(on, FAR, { ...CROWD, vehicles })).toBe(on);
      expect(nextAutoDensity(on, FAR, { ...CROWD, perSpot })).toBe(on);
      expect(nextAutoDensity(on, Number.NaN, CROWD)).toBe(on);
    }
  });

  it("goes off past the far side of any threshold", () => {
    expect(nextAutoDensity(true, AUTO_DENSITY_LEAVE_ZOOM, CROWD)).toBe(false);
    const fewer = { ...CROWD, vehicles: AUTO_DENSITY_LEAVE_VEHICLES - 1 };
    expect(nextAutoDensity(true, FAR, fewer)).toBe(false);
    const looser = { ...CROWD, perSpot: AUTO_DENSITY_LEAVE_PER_SPOT - 0.1 };
    expect(nextAutoDensity(true, FAR, looser)).toBe(false);
  });
});

describe("densityGate", () => {
  it("keeps the sprites until the plate is on screen", () => {
    expect(densityGate.update(undefined, FAR, MANY, CROWD)).toBe(false);
    expect(densityGate.isEngaged()).toBe(true);
    densityGate.setCovered(true);
    expect(densityGate.update(undefined, FAR, MANY, CROWD)).toBe(true);
  });

  it("obeys the user's key either way", () => {
    densityGate.setCovered(true);
    expect(densityGate.update(false, FAR, MANY, CROWD)).toBe(false);
    expect(densityGate.isEngaged()).toBe(false);
    // Switched on by hand it uses the lower thresholds it always had.
    expect(densityGate.update(true, FAR, DENSITY_MIN_VEHICLES, CROWD)).toBe(true);
    expect(densityGate.isEngaged()).toBe(false);
  });

  it("says when a plate that was asked for waits for the camera to go out", () => {
    const { result } = renderHook(() => useDensityTooClose());
    const at = (toggle: boolean | undefined, zoom: number, vehicles = DENSITY_MIN_VEHICLES) =>
      act(() => {
        densityGate.update(toggle, zoom, vehicles, CROWD);
      });
    at(true, DENSITY_ZOOM_THRESHOLD);
    expect(result.current).toBe(true);
    at(true, DENSITY_ZOOM_THRESHOLD - 0.1);
    expect(result.current).toBe(false);
    // Zooming out would not help a fleet that is too small, or a plate nobody asked for.
    at(true, DENSITY_ZOOM_THRESHOLD, DENSITY_MIN_VEHICLES - 1);
    expect(result.current).toBe(false);
    at(undefined, DENSITY_ZOOM_THRESHOLD);
    expect(result.current).toBe(false);
  });

  it("tells React when it flips and not on every frame", () => {
    const listener = vi.fn();
    const unsubscribe = densityGate.subscribe(listener);
    const { result } = renderHook(() => useAutoDensity());
    expect(result.current).toBe(false);
    act(() => {
      for (let i = 0; i < 5; i++) densityGate.update(undefined, FAR, MANY, CROWD);
    });
    expect(result.current).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    act(() => densityGate.reset());
    expect(result.current).toBe(false);
    unsubscribe();
  });
});
