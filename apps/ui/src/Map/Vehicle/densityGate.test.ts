import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { densityGate, useAutoDensity } from "./densityGate";
import {
  AUTO_DENSITY_ENTER_VEHICLES,
  AUTO_DENSITY_ENTER_ZOOM,
  AUTO_DENSITY_LEAVE_VEHICLES,
  AUTO_DENSITY_LEAVE_ZOOM,
  DENSITY_MIN_VEHICLES,
  nextAutoDensity,
} from "./densityView";

const FAR = AUTO_DENSITY_ENTER_ZOOM - 1;
const MANY = AUTO_DENSITY_ENTER_VEHICLES;

afterEach(() => {
  densityGate.setCovered(false);
  densityGate.reset();
});

describe("nextAutoDensity", () => {
  it("comes on for a large fleet seen from far out, and only then", () => {
    expect(nextAutoDensity(false, FAR, MANY)).toBe(true);
    expect(nextAutoDensity(false, AUTO_DENSITY_ENTER_ZOOM, MANY)).toBe(false);
    expect(nextAutoDensity(false, FAR, MANY - 1)).toBe(false);
  });

  it("stays put between the thresholds, whichever way it is", () => {
    const zoom = (AUTO_DENSITY_ENTER_ZOOM + AUTO_DENSITY_LEAVE_ZOOM) / 2;
    const count = (AUTO_DENSITY_ENTER_VEHICLES + AUTO_DENSITY_LEAVE_VEHICLES) / 2;
    for (const on of [true, false]) {
      expect(nextAutoDensity(on, zoom, MANY)).toBe(on);
      expect(nextAutoDensity(on, FAR, count)).toBe(on);
      expect(nextAutoDensity(on, Number.NaN, MANY)).toBe(on);
    }
  });

  it("goes off past the far side of either threshold", () => {
    expect(nextAutoDensity(true, AUTO_DENSITY_LEAVE_ZOOM, MANY)).toBe(false);
    expect(nextAutoDensity(true, FAR, AUTO_DENSITY_LEAVE_VEHICLES - 1)).toBe(false);
  });
});

describe("densityGate", () => {
  it("keeps the sprites until the plate is on screen", () => {
    expect(densityGate.update(undefined, FAR, MANY)).toBe(false);
    expect(densityGate.isEngaged()).toBe(true);
    densityGate.setCovered(true);
    expect(densityGate.update(undefined, FAR, MANY)).toBe(true);
  });

  it("obeys the user's key either way", () => {
    densityGate.setCovered(true);
    expect(densityGate.update(false, FAR, MANY)).toBe(false);
    expect(densityGate.isEngaged()).toBe(false);
    // Switched on by hand it uses the lower thresholds it always had.
    expect(densityGate.update(true, FAR, DENSITY_MIN_VEHICLES)).toBe(true);
    expect(densityGate.isEngaged()).toBe(false);
  });

  it("tells React when it flips and not on every frame", () => {
    const listener = vi.fn();
    const unsubscribe = densityGate.subscribe(listener);
    const { result } = renderHook(() => useAutoDensity());
    expect(result.current).toBe(false);
    act(() => {
      for (let i = 0; i < 5; i++) densityGate.update(undefined, FAR, MANY);
    });
    expect(result.current).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    act(() => densityGate.reset());
    expect(result.current).toBe(false);
    unsubscribe();
  });
});
