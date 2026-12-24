import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import client from "@/utils/client";
import { useModeGuard } from "./useModeGuard";
import { type RunState, useResetRequest } from "./useResetRequest";

vi.mock("@/utils/client", () => ({
  default: {
    reset: vi.fn().mockResolvedValue({ data: undefined }),
    onReset: vi.fn(),
    offReset: vi.fn(),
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
    const onReset = vi.mocked(client.onReset).mock.calls[0][0];
    act(() => onReset({ vehicles: [], directions: [] } as never));
    act(() => result.current.reset());
    expect(client.reset).toHaveBeenCalledOnce();
  });
});
