import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { announceWorldChange } from "@/data/worldChange";
import client from "@/utils/client";
import { useModeGuard } from "./useModeGuard";
import {
  type PlacedOnMap,
  type RunState,
  useMapSwitchRequest,
  useResetRequest,
} from "./useResetRequest";

vi.mock("@/utils/client", () => ({
  default: {
    reset: vi.fn().mockResolvedValue({ data: undefined }),
  },
}));

const fresh: RunState = { running: false, distance: 0, jobs: 0 };

function setup(initial: RunState) {
  return renderHook(
    (run: RunState) => {
      const guard = useModeGuard(null);
      return { guard, reset: useResetRequest(guard, run) };
    },
    { initialProps: initial }
  );
}

beforeEach(() => vi.clearAllMocks());

describe("useResetRequest", () => {
  it("resets at once when there is nothing to lose", () => {
    const { result } = setup(fresh);
    act(() => result.current.reset());
    expect(client.reset).toHaveBeenCalledOnce();
    expect(result.current.guard.pending).toBeNull();
  });

  it("asks once the simulation has run, also after it was paused", () => {
    const { result, rerender } = setup({ ...fresh, running: true });
    rerender(fresh);
    act(() => result.current.reset());
    expect(client.reset).not.toHaveBeenCalled();
    expect(result.current.guard.pending).toMatchObject({ loses: "this run", label: "Reset" });

    act(() => result.current.guard.confirm());
    expect(client.reset).toHaveBeenCalledOnce();
  });

  it("asks about a run that happened before this page was opened", () => {
    const { result } = setup({ ...fresh, distance: 12.4 });
    act(() => result.current.reset());
    expect(client.reset).not.toHaveBeenCalled();
  });

  it("counts the jobs that would go", () => {
    const { result } = setup({ ...fresh, jobs: 3 });
    act(() => result.current.reset());
    expect(result.current.guard.pending?.loses).toBe("this run and its 3 jobs");
  });

  it("stops asking after a reset, although the old distance is still on screen", () => {
    const { result } = setup({ ...fresh, distance: 12.4 });
    act(() => announceWorldChange("new-run"));
    act(() => result.current.reset());
    expect(client.reset).toHaveBeenCalledOnce();
  });
});

describe("useMapSwitchRequest", () => {
  const nothing: PlacedOnMap = {
    geofences: 0,
    heatZones: 0,
    incidents: 0,
    startPoints: 0,
    parking: 0,
  };

  function setupSwitch(run: Partial<RunState>, placed: Partial<PlacedOnMap> = {}) {
    const activate = vi.fn();
    const { result } = renderHook(() => {
      const guard = useModeGuard(null);
      const switchMap = useMapSwitchRequest(guard, { ...fresh, ...run }, { ...nothing, ...placed });
      return { guard, switchMap };
    });
    act(() => result.current.switchMap(activate));
    return { result, activate };
  }

  it("switches at once when there is nothing to lose", () => {
    const { result, activate } = setupSwitch({});
    expect(activate).toHaveBeenCalledOnce();
    expect(result.current.guard.pending).toBeNull();
  });

  it("names everything that would go, and switches only when told to", () => {
    const { result, activate } = setupSwitch(
      { running: true, jobs: 2 },
      { geofences: 1, heatZones: 3, incidents: 1, startPoints: 2, parking: 1 }
    );
    expect(activate).not.toHaveBeenCalled();
    expect(result.current.guard.pending).toMatchObject({
      loses:
        "this run, 2 jobs, 1 geofence, 3 heat zones, 1 incident, 2 start points and 1 parking condition",
      label: "Switch map",
    });
    act(() => result.current.guard.confirm());
    expect(activate).toHaveBeenCalledOnce();
  });

  it("asks about zones although nothing has run, and leaves them on Keep", () => {
    const { result, activate } = setupSwitch({}, { geofences: 2 });
    expect(result.current.guard.pending?.loses).toBe("2 geofences");
    act(() => result.current.guard.dismiss());
    expect(activate).not.toHaveBeenCalled();
  });
});
