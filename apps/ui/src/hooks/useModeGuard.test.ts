import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useGuardedExit, useModeGuard } from "./useModeGuard";

describe("useModeGuard", () => {
  it("runs the action straight away when the active mode holds nothing", () => {
    const { result } = renderHook(() => useModeGuard(null));
    const action = vi.fn();

    act(() => result.current.request(action));

    expect(action).toHaveBeenCalledOnce();
    expect(result.current.pending).toBeNull();
  });

  it("holds the action and names what would be lost", () => {
    const { result } = renderHook(() => useModeGuard("4-point zone"));
    const action = vi.fn();

    act(() => result.current.request(action));

    expect(action).not.toHaveBeenCalled();
    expect(result.current.pending?.loses).toBe("4-point zone");
  });

  it("confirming runs the held action exactly once", () => {
    const { result } = renderHook(() => useModeGuard("4-point zone"));
    const action = vi.fn();

    act(() => result.current.request(action));
    act(() => result.current.confirm());

    expect(action).toHaveBeenCalledOnce();
    expect(result.current.pending).toBeNull();
  });

  it("dismissing drops the action and keeps the mode", () => {
    const { result } = renderHook(() => useModeGuard("half-placed job"));
    const action = vi.fn();

    act(() => result.current.request(action));
    act(() => result.current.dismiss());

    expect(action).not.toHaveBeenCalled();
    expect(result.current.pending).toBeNull();
  });

  it("honours the request when the mode lets go of its work while we ask", () => {
    // The polygon was finished (or cancelled) elsewhere: there is nothing left
    // to discard, so the thing the operator asked for should just happen.
    const { result, rerender } = renderHook(
      ({ dirty }: { dirty: string | null }) => useModeGuard(dirty),
      { initialProps: { dirty: "4-point zone" as string | null } }
    );
    const action = vi.fn();

    act(() => result.current.request(action));
    expect(action).not.toHaveBeenCalled();

    rerender({ dirty: null });

    expect(action).toHaveBeenCalledOnce();
    expect(result.current.pending).toBeNull();
  });

  it("asks about the run itself even when the mode holds nothing", () => {
    const { result, rerender } = renderHook(
      ({ dirty }: { dirty: string | null }) => useModeGuard(dirty),
      { initialProps: { dirty: null as string | null } }
    );
    const action = vi.fn();

    act(() => result.current.request(action, { loses: "this run", label: "Reset" }));
    expect(action).not.toHaveBeenCalled();
    expect(result.current.pending).toMatchObject({ loses: "this run", label: "Reset" });

    // No mode is dirty, and that is not a reason to go ahead: the question was
    // never about the mode.
    rerender({ dirty: null });
    expect(action).not.toHaveBeenCalled();

    act(() => result.current.confirm());
    expect(action).toHaveBeenCalledOnce();
  });

  it("names both when a reset would also drop the mode's work", () => {
    const { result } = renderHook(() => useModeGuard("4-point zone"));
    act(() => result.current.request(vi.fn(), { loses: "this run", label: "Reset" }));
    expect(result.current.pending?.loses).toBe("this run and 4-point zone");
  });

  it("keeps `request` stable while the mode's dirtiness changes", () => {
    const { result, rerender } = renderHook(
      ({ dirty }: { dirty: string | null }) => useModeGuard(dirty),
      { initialProps: { dirty: null as string | null } }
    );

    const first = result.current.request;
    rerender({ dirty: "2 selected vehicles" });

    expect(result.current.request).toBe(first);
  });
});

describe("useGuardedExit", () => {
  const setup = (kind: string, dirty: string | null) => {
    const exit = vi.fn();
    const hook = renderHook(
      ({ mode }) => {
        const guard = useModeGuard(mode ? dirty : null);
        return { guard, leave: useGuardedExit(mode, guard.request) };
      },
      { initialProps: { mode: { kind, exit } as { kind: string; exit: () => void } | null } }
    );
    return { exit, ...hook };
  };

  it("asks before a drawn geofence is thrown away", () => {
    const { exit, result } = setup("draw-geofence", "the 4-point geofence");
    act(() => result.current.leave());
    expect(exit).not.toHaveBeenCalled();
    expect(result.current.guard.pending?.loses).toBe("the 4-point geofence");
    act(() => result.current.guard.confirm());
    expect(exit).toHaveBeenCalledOnce();
  });

  it("leaves at once when nothing is drawn yet", () => {
    const { exit, result } = setup("draw-geofence", null);
    act(() => result.current.leave());
    expect(exit).toHaveBeenCalledOnce();
  });

  it("does not ask in a mode that holds only a pick", () => {
    const { exit, result } = setup("dispatch", "3 selected units");
    act(() => result.current.leave());
    expect(exit).toHaveBeenCalledOnce();
  });

  it("leaves nothing twice when the geofence was finished meanwhile", () => {
    const { exit, result, rerender } = setup("draw-geofence", "the 4-point geofence");
    act(() => result.current.leave());
    rerender({ mode: null });
    expect(exit).not.toHaveBeenCalled();
    expect(result.current.guard.pending).toBeNull();
  });
});
