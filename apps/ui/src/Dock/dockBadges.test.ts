import { describe, expect, it } from "vitest";
import { DispatchState } from "@/hooks/useDispatchState";
import { buildDockBadges, type DockBadgeInput } from "./dockBadges";

const QUIET = {
  dispatch: { dispatchState: DispatchState.BROWSE, selectedForDispatch: [] },
  breachedJobs: 0,
  openIncidents: 0,
  faults: { config: null, status: null },
  isRecording: false,
} as unknown as DockBadgeInput;

const MISBEHAVING = {
  config: { enabled: true, vehicles: {} },
  status: { frozen: 1, dead: 1, teleporting: 0 },
} as unknown as DockBadgeInput["faults"];

describe("buildDockBadges", () => {
  it("counts one of a thing as one", () => {
    const badges = buildDockBadges({
      ...QUIET,
      breachedJobs: 1,
      openIncidents: 1,
      activeConditions: 1,
    });
    expect(badges.jobs?.label).toBe("1 job past SLA");
    expect(badges.incidents?.label).toBe("1 open incident");
    expect(badges.conditions?.label).toBe("1 condition in force");
  });

  it("puts misbehaving devices on Conditions, ahead of the conditions in force", () => {
    const badges = buildDockBadges({ ...QUIET, activeConditions: 3, faults: MISBEHAVING });
    expect(badges.conditions).toEqual({
      count: 2,
      tone: "error",
      label: "2 misbehaving devices, 3 conditions in force",
    });
  });
});
