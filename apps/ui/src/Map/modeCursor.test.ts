import { describe, it, expect } from "vitest";
import { DispatchState } from "@/hooks/useDispatchState";
import type { InteractionModeKind } from "@/hooks/useInteractionMode";
import { cursorForMode, placesPointOnClick } from "./modeCursor";

describe("cursorForMode", () => {
  const table: [InteractionModeKind, string][] = [
    ["browse", "grab"],
    ["draw-geofence", "crosshair"],
    ["draw-heatzone", "crosshair"],
    ["place-job", "crosshair"],
    ["pick-point", "crosshair"],
    ["edit-heatzone", "default"],
  ];

  for (const [kind, cursor] of table) {
    it(`maps ${kind} to ${cursor}`, () => {
      expect(cursorForMode(kind)).toBe(cursor);
    });
  }

  it("defers to the dispatch state machine in dispatch mode", () => {
    expect(cursorForMode("dispatch", DispatchState.ROUTE)).toBe("crosshair");
    expect(cursorForMode("dispatch", DispatchState.DISPATCH)).toBe("wait");
    expect(cursorForMode("dispatch", DispatchState.SELECT)).toBe("grab");
  });

  it("falls back to grab when dispatch mode has no state yet", () => {
    expect(cursorForMode("dispatch")).toBe("grab");
  });

  it("ignores the dispatch state outside dispatch mode", () => {
    expect(cursorForMode("browse", DispatchState.DISPATCH)).toBe("grab");
    expect(cursorForMode("draw-heatzone", DispatchState.DISPATCH)).toBe("crosshair");
  });
});

describe("placesPointOnClick", () => {
  it("is true while dispatch is placing stops, so a vehicle under the pointer is not picked", () => {
    expect(placesPointOnClick("dispatch", DispatchState.ROUTE)).toBe(true);
  });

  it("is true for every tool that places points", () => {
    for (const kind of ["place-job", "pick-point", "draw-geofence", "draw-heatzone"] as const) {
      expect(placesPointOnClick(kind)).toBe(true);
    }
  });

  it("is false while vehicles are there to be picked", () => {
    expect(placesPointOnClick("browse")).toBe(false);
    expect(placesPointOnClick("edit-heatzone")).toBe(false);
    expect(placesPointOnClick("dispatch", DispatchState.SELECT)).toBe(false);
    expect(placesPointOnClick("dispatch", DispatchState.RESULTS)).toBe(false);
  });
});
