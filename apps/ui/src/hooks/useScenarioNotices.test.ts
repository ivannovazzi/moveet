import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { toast } from "@/lib/toast";
import type { RepeatableRunStatus, ScenarioEventPayload, ScenarioRunResult } from "@/types";
import { useRequestedRun } from "./runFocus";
import { useScenarioNotices } from "./useScenarioNotices";

let live: (data: ScenarioEventPayload) => void;
let repeatable: (status: RepeatableRunStatus) => void;
vi.mock("@/utils/client", () => ({
  default: {
    onScenarioEvent: (handler: typeof live) => {
      live = handler;
      return () => {};
    },
    onRepeatableRun: (handler: typeof repeatable) => {
      repeatable = handler;
      return () => {};
    },
  },
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const result: ScenarioRunResult = {
  runId: "r1",
  outcome: "completed",
  verdict: "failed",
  assertions: [
    { type: "t", label: "late jobs", state: "failed", expected: "<= 2 late", actual: "9 late" },
  ],
  eventErrors: [],
  routing: { failed: 0 },
};

const open = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  renderHook(() => useScenarioNotices(open));
});

describe("useScenarioNotices", () => {
  it("announces the end of a run with its result, its tempo and a way to it", () => {
    live({
      type: "scenario:completed",
      name: "Rush",
      run: result,
      tempo: { during: 360, after: 1 },
    });
    expect(toast.error).toHaveBeenCalledWith(
      "Rush failed. 0 of 1 assertion held. Tempo is back to 1×.",
      expect.objectContaining({ action: expect.objectContaining({ label: "See result" }) })
    );
    const { action } = vi.mocked(toast.error).mock.calls[0][1]!;
    action!.onClick();
    expect(open).toHaveBeenCalledWith("session", "runs");
    // The runs panel mounts after this, and still opens the run, once.
    const show = vi.fn();
    const { rerender } = renderHook(() => useRequestedRun(show));
    rerender();
    expect(show.mock.calls).toEqual([["r1"]]);
    act(() => action!.onClick());
    expect(show).toHaveBeenCalledTimes(2);
  });

  it("says when the simulation is left at a high tempo", () => {
    live({ type: "scenario:completed", name: "Rush", tempo: { during: 60, after: 60 } });
    expect(toast.info).toHaveBeenCalledWith(
      "Rush ended. Tempo is still 60×.",
      expect.objectContaining({ action: undefined })
    );
  });

  it("speaks of a stopped run only when that changed the tempo", () => {
    live({ type: "scenario:stopped", name: "Rush", tempo: { during: 1, after: 1 } });
    live({ type: "scenario:event" });
    expect(toast.info).not.toHaveBeenCalled();
    live({ type: "scenario:stopped", name: "Rush", tempo: { during: 360, after: 1 } });
    expect(toast.info).toHaveBeenCalledWith(
      "Rush stopped. Tempo is back to 1×.",
      expect.anything()
    );
  });

  it("announces how a repeatable run ended", () => {
    repeatable({ state: "running", scenario: "Rush", seed: 4, progress: 0.5 });
    expect(toast.success).not.toHaveBeenCalled();
    repeatable({
      state: "completed",
      scenario: "Rush",
      seed: 4,
      progress: 1,
      runId: "r2",
      verdict: "passed",
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Rush with seed 4 passed.",
      expect.objectContaining({ action: expect.objectContaining({ label: "See result" }) })
    );
    repeatable({ state: "failed", scenario: "Rush", seed: 4, progress: 0, error: "no map" });
    expect(toast.error).toHaveBeenCalledWith("Rush with seed 4 could not run: no map");
  });
});
