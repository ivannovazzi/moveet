import { describe, expect, it, vi } from "vitest";
import { DispatchState } from "@/hooks/useDispatchState";
import type { InteractionMode } from "@/hooks/useInteractionMode";
import { MODE_LAUNCH_ITEMS, describeMode, type ModeContext } from "./modeDescriptors";

function ctx(overrides: Partial<ModeContext> = {}): ModeContext {
  return {
    dispatch: {
      state: DispatchState.SELECT,
      selectedCount: 0,
      stopCount: 0,
      assignmentCount: 0,
      successCount: 0,
      failureCount: 0,
      onExit: vi.fn(),
      onDispatch: vi.fn(),
      onRetryFailed: vi.fn(),
      onClear: vi.fn(),
      onSelectVisible: vi.fn(),
      visibleCount: 12,
    },
    geofence: { vertexCount: 0, onCancel: vi.fn(), onConfirm: vi.fn(), onUndo: vi.fn() },
    job: { stage: "pickup", onCancel: vi.fn(), onBack: vi.fn() },
    heatzone: {
      onStopDraw: vi.fn(),
      onDeselect: vi.fn(),
      onDelete: vi.fn(),
      intensity: 0.5,
      onIntensityChange: vi.fn(),
    },
    pick: { purpose: null, busy: false, error: null, onCancel: vi.fn() },
    ...overrides,
  };
}

const describeKind = (mode: InteractionMode, c: ModeContext = ctx()) => describeMode(mode, c);

describe("describeMode: one-click picks", () => {
  it("names the vehicle being relocated and cancels on Escape", () => {
    const onCancel = vi.fn();
    const d = describeKind(
      { kind: "pick-point", purpose: "relocate" },
      ctx({
        pick: {
          purpose: { kind: "relocate", vehicleId: "5", vehicleName: "Truck-6" },
          busy: false,
          error: null,
          onCancel,
        },
      })
    );
    expect(d).toMatchObject({
      kind: "pick-point",
      label: "Relocate",
      status: "Truck-6",
      tone: "accent",
    });
    expect(d?.dirty).toBeNull();
    d?.exit();
    expect(onCancel).toHaveBeenCalled();
  });

  it("turns warn and says why when a click was refused", () => {
    const d = describeKind(
      { kind: "pick-point", purpose: "relocate" },
      ctx({
        pick: {
          purpose: { kind: "relocate", vehicleId: "5", vehicleName: "Truck-6" },
          busy: false,
          error: "Outside the road network: pick again",
          onCancel: vi.fn(),
        },
      })
    );
    expect(d).toMatchObject({ tone: "warn", status: "Outside the road network: pick again" });
  });

  it("labels each start-point pick", () => {
    const label = (purpose: NonNullable<ModeContext["pick"]["purpose"]>) =>
      describeKind(
        { kind: "pick-point", purpose: purpose.kind },
        ctx({ pick: { purpose, busy: false, error: null, onCancel: vi.fn() } })
      )?.label;
    expect(label({ kind: "start-point" })).toBe("Add start point");
    expect(label({ kind: "start-point-move", key: "k" })).toBe("Move start point");
    expect(label({ kind: "start-destination", key: "k" })).toBe("Set destination");
  });

  it("never offers a pick in the launcher: it starts from what it is for", () => {
    expect(MODE_LAUNCH_ITEMS.map((i) => i.kind)).not.toContain("pick-point");
  });
});

describe("describeMode", () => {
  it("says nothing while browsing", () => {
    expect(describeKind({ kind: "browse" })).toBeNull();
  });

  it("describes every mode the union can be in", () => {
    const modes: InteractionMode[] = [
      { kind: "dispatch" },
      { kind: "draw-geofence" },
      { kind: "place-job" },
      { kind: "draw-heatzone" },
      { kind: "edit-heatzone", id: "hz-1" },
      { kind: "pick-point", purpose: "relocate" },
    ];

    for (const mode of modes) {
      const d = describeKind(mode);
      expect(d, mode.kind).not.toBeNull();
      expect(d?.label).toBeTruthy();
      expect(d?.exitLabel).toBeTruthy();
    }
  });

  describe("dispatch", () => {
    it("gates the Dispatch action on having an assignment", () => {
      const withNone = describeKind(
        { kind: "dispatch" },
        ctx({
          dispatch: { ...ctx().dispatch, state: DispatchState.ROUTE, assignmentCount: 0 },
        })
      );
      expect(withNone?.primary?.enabled).toBe(false);

      const withOne = describeKind(
        { kind: "dispatch" },
        ctx({
          dispatch: {
            ...ctx().dispatch,
            state: DispatchState.ROUTE,
            assignmentCount: 1,
            stopCount: 2,
          },
        })
      );
      expect(withOne?.primary?.label).toBe("Dispatch");
      expect(withOne?.primary?.enabled).toBe(true);
      expect(withOne?.status).toBe("1 vehicle · 2 stops");
    });

    it("says how to begin, and then what is missing", () => {
      const status = (dispatch: Partial<ModeContext["dispatch"]>) =>
        describeKind({ kind: "dispatch" }, ctx({ dispatch: { ...ctx().dispatch, ...dispatch } }))
          ?.status;

      expect(status({})).toBe("Click vehicles");
      expect(status({ state: DispatchState.ROUTE, selectedCount: 2 })).toBe(
        "2 selected · click the map for a stop"
      );
      expect(
        status({ state: DispatchState.ROUTE, selectedCount: 3, assignmentCount: 2, stopCount: 2 })
      ).toBe("2 vehicles · 2 stops · 1 without a stop");
    });

    it("is dirty once vehicles are selected, clean before that", () => {
      expect(describeKind({ kind: "dispatch" })?.dirty).toBeNull();
      expect(
        describeKind(
          { kind: "dispatch" },
          ctx({ dispatch: { ...ctx().dispatch, selectedCount: 3 } })
        )?.dirty
      ).toBe("3 selected vehicles");
    });

    it("marks the in-flight phase busy and offers no primary action", () => {
      const d = describeKind(
        { kind: "dispatch" },
        ctx({ dispatch: { ...ctx().dispatch, state: DispatchState.DISPATCH } })
      );
      expect(d?.busy).toBe(true);
      expect(d?.primary).toBeUndefined();
    });

    it("offers a retry only when something failed", () => {
      const clean = describeKind(
        { kind: "dispatch" },
        ctx({
          dispatch: { ...ctx().dispatch, state: DispatchState.RESULTS, successCount: 2 },
        })
      );
      expect(clean?.primary?.label).toBe("Done");
      expect(clean?.tone).toBe("ok");
      expect(clean?.dirty).toBeNull();

      const failed = describeKind(
        { kind: "dispatch" },
        ctx({
          dispatch: {
            ...ctx().dispatch,
            state: DispatchState.RESULTS,
            successCount: 1,
            failureCount: 2,
          },
        })
      );
      expect(failed?.primary?.label).toBe("Retry failed");
      expect(failed?.tone).toBe("warn");
      expect(failed?.status).toBe("1 sent · 2 failed");
    });
  });

  describe("draw-geofence", () => {
    it("cannot be finished below the minimum vertex count", () => {
      const short = describeKind(
        { kind: "draw-geofence" },
        ctx({ geofence: { ...ctx().geofence, vertexCount: 2 } })
      );
      expect(short?.primary?.enabled).toBe(false);
      expect(short?.dirty).toBe("the 2-point geofence");

      const ready = describeKind(
        { kind: "draw-geofence" },
        ctx({ geofence: { ...ctx().geofence, vertexCount: 3 } })
      );
      expect(ready?.primary?.enabled).toBe(true);
      expect(ready?.status).toBe("3 points");
    });

    it("exits by cancelling the draw, not by confirming it", () => {
      const onCancel = vi.fn();
      const onConfirm = vi.fn();
      describeKind(
        { kind: "draw-geofence" },
        ctx({ geofence: { vertexCount: 4, onCancel, onConfirm } })
      )?.exit();

      expect(onCancel).toHaveBeenCalledOnce();
      expect(onConfirm).not.toHaveBeenCalled();
    });
  });

  describe("place-job", () => {
    it("tracks the two clicks and is dirty only after the pickup lands", () => {
      const pickup = describeKind({ kind: "place-job" });
      expect(pickup?.status).toBe("Pickup");
      expect(pickup?.dirty).toBeNull();

      const dropoff = describeKind(
        { kind: "place-job" },
        ctx({ job: { stage: "dropoff", onCancel: vi.fn() } })
      );
      expect(dropoff?.status).toBe("Dropoff");
      expect(dropoff?.dirty).toBe("half-placed job");
    });
  });

  describe("heat zones", () => {
    it("says the map is locked, in both authoring modes", () => {
      expect(describeKind({ kind: "draw-heatzone" })?.locksPan).toBe(true);
      expect(describeKind({ kind: "edit-heatzone", id: "hz-1" })?.locksPan).toBe(true);
    });

    it("says that a zone is dragged, since a click draws nothing", () => {
      expect(describeKind({ kind: "draw-heatzone" })?.status).toMatch(/drag/i);
      const launch = MODE_LAUNCH_ITEMS.find((item) => item.kind === "draw-heatzone");
      expect(launch?.description).toMatch(/drag/i);
    });

    it("hands the rail an inline intensity control while a zone is selected", () => {
      const d = describeKind({ kind: "edit-heatzone", id: "hz-1" });
      expect(d?.control).toBeDefined();
      // Delete and Done stay exactly where they were.
      expect(d?.actions?.map((a) => a.label)).toEqual(["Delete"]);
      expect(d?.exitLabel).toBe("Done");
    });

    it("offers no control when there is no selected zone to read an intensity from", () => {
      const d = describeKind(
        { kind: "edit-heatzone", id: "hz-1" },
        ctx({
          heatzone: {
            onStopDraw: vi.fn(),
            onDeselect: vi.fn(),
            intensity: null,
            onIntensityChange: vi.fn(),
          },
        })
      );
      expect(d?.control).toBeUndefined();
    });

    it("gives drawing no inline control — there is no zone to tune yet", () => {
      expect(describeKind({ kind: "draw-heatzone" })?.control).toBeUndefined();
    });

    it("leaves drawing through the editor's own stop, so Escape and Done agree", () => {
      const onStopDraw = vi.fn();
      const d = describeKind(
        { kind: "draw-heatzone" },
        ctx({
          heatzone: {
            onStopDraw,
            onDeselect: vi.fn(),
            intensity: null,
            onIntensityChange: vi.fn(),
          },
        })
      );

      d?.exit();
      d?.primary?.run();

      expect(onStopDraw).toHaveBeenCalledTimes(2);
    });
  });
});

describe("the keys a mode puts on the dock", () => {
  it("offers the bulk pick before anything is selected, and the undo of it after", () => {
    const empty = describeKind({ kind: "dispatch" });
    expect(empty?.actions?.map((a) => a.label)).toEqual(["Select 12"]);

    const picked = describeKind(
      { kind: "dispatch" },
      ctx({ dispatch: { ...ctx().dispatch, selectedCount: 3 } })
    );
    expect(picked?.actions?.map((a) => a.label)).toEqual(["Clear"]);
  });

  it("offers no bulk pick when there is nothing on screen to pick", () => {
    const d = describeKind(
      { kind: "dispatch" },
      ctx({ dispatch: { ...ctx().dispatch, visibleCount: 0 } })
    );
    expect(d?.actions).toEqual([]);
  });

  it("clears without leaving, and exits by the key that says Exit", () => {
    const onClear = vi.fn();
    const onExit = vi.fn();
    const d = describeKind(
      { kind: "dispatch" },
      ctx({ dispatch: { ...ctx().dispatch, selectedCount: 2, onClear, onExit } })
    );

    // "Clear" used to be the *exit* label, so clearing dumped the operator back
    // to browse and starting over meant re-entering the mode.
    d?.actions?.[0].run();
    expect(onClear).toHaveBeenCalledOnce();
    expect(onExit).not.toHaveBeenCalled();
    expect(d?.exitLabel).toBe("Exit");
  });

  it("keeps undo on the bar for the whole draw, disabled at zero points", () => {
    const onUndo = vi.fn();
    const empty = describeKind(
      { kind: "draw-geofence" },
      ctx({ geofence: { ...ctx().geofence, onUndo } })
    );
    expect(empty?.actions?.[0].label).toBe("Undo point");
    expect(empty?.actions?.[0].enabled).toBe(false);

    const drawn = describeKind(
      { kind: "draw-geofence" },
      ctx({ geofence: { ...ctx().geofence, vertexCount: 2, onUndo } })
    );
    expect(drawn?.actions?.[0].enabled).toBe(true);
    drawn?.actions?.[0].run();
    expect(onUndo).toHaveBeenCalledOnce();
  });

  it("lets a job step back only once the pickup is down", () => {
    expect(describeKind({ kind: "place-job" })?.actions).toEqual([]);

    const atDropoff = describeKind(
      { kind: "place-job" },
      ctx({ job: { ...ctx().job, stage: "dropoff" } })
    );
    expect(atDropoff?.actions?.map((a) => a.label)).toEqual(["Re-place pickup"]);
  });

  it("offers Delete only while a heat zone is selected, never mid-lasso", () => {
    expect(
      describeKind({ kind: "edit-heatzone", id: "hz-1" })?.actions?.map((a) => a.label)
    ).toEqual(["Delete"]);
    expect(
      describeKind(
        { kind: "edit-heatzone", id: "hz-1" },
        ctx({ heatzone: { ...ctx().heatzone, onDelete: undefined } })
      )?.actions
    ).toEqual([]);
    expect(describeKind({ kind: "draw-heatzone" })?.actions ?? []).toEqual([]);
  });

  it("never puts more than two side keys on the bar", () => {
    const modes: InteractionMode[] = [
      { kind: "dispatch" },
      { kind: "draw-geofence" },
      { kind: "place-job" },
      { kind: "draw-heatzone" },
      { kind: "edit-heatzone", id: "hz-1" },
      { kind: "pick-point", purpose: "relocate" },
    ];
    for (const mode of modes) {
      expect(describeKind(mode)?.actions?.length ?? 0, mode.kind).toBeLessThanOrEqual(2);
    }
  });
});

describe("MODE_LAUNCH_ITEMS", () => {
  it("offers every startable mode exactly once, with a shortcut", () => {
    expect(MODE_LAUNCH_ITEMS.map((i) => i.kind)).toEqual([
      "dispatch",
      "place-job",
      "draw-geofence",
      "draw-heatzone",
    ]);
    for (const item of MODE_LAUNCH_ITEMS) {
      expect(item.shortcut, item.kind).toMatch(/^[A-Z]$/);
    }
  });
});
