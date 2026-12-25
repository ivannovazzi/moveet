import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDockNavigation } from "./useDockNavigation";

const setup = () => renderHook(() => useDockNavigation());

describe("useDockNavigation", () => {
  it("keeps the console open beside Tempo", () => {
    const { result } = setup();
    act(() => result.current.open("fleet"));
    act(() => result.current.toggleTempo());
    expect(result.current.expanded).toBe("fleet");
    expect(result.current.tempoOpen).toBe(true);

    // And the other way round: another section does not take Tempo away.
    act(() => result.current.toggle("monitor"));
    expect(result.current.expanded).toBe("monitor");
    expect(result.current.tempoOpen).toBe(true);
  });

  it("never shows Tempo and the launcher together: they open over the same spot", () => {
    const { result } = setup();
    act(() => result.current.toggleTempo());
    act(() => result.current.setLauncherOpen(true));
    expect(result.current.tempoOpen).toBe(false);
    act(() => result.current.toggleTempo());
    expect(result.current.launcherOpen).toBe(false);
  });

  it("closes the console without closing Tempo", () => {
    const { result } = setup();
    act(() => result.current.open("fleet"));
    act(() => result.current.toggleTempo());
    act(() => result.current.close());
    expect(result.current.expanded).toBeNull();
    expect(result.current.tempoOpen).toBe(true);
  });

  it("shows Dispatch while a dispatch is being made, and the view before it afterwards", () => {
    const { result, rerender } = renderHook(useDockNavigation, {
      initialProps: { dispatching: false },
    });
    act(() => result.current.open("fleet", "jobs"));
    rerender({ dispatching: true });
    expect(result.current.tab).toBe("dispatch");
    // The dispatch ends while the console is closed, or shows something else.
    act(() => result.current.close());
    rerender({ dispatching: false });
    act(() => result.current.open("fleet"));
    expect(result.current.tab).toBe("jobs");
  });

  it("does not open the Dispatch view without a dispatch", () => {
    const { result } = setup();
    act(() => result.current.open("fleet", "dispatch"));
    expect(result.current.tab).toBe("list");
    act(() => result.current.selectTab("dispatch"));
    expect(result.current.tab).toBe("list");
  });

  it("closes one thing per Escape, what floats on top first", () => {
    const { result } = setup();
    act(() => result.current.open("fleet"));
    act(() => result.current.toggleTempo());
    act(() => result.current.dismissTop());
    expect(result.current.tempoOpen).toBe(false);
    expect(result.current.expanded).toBe("fleet");
    act(() => result.current.dismissTop());
    expect(result.current.expanded).toBeNull();
    expect(result.current.panelOpen).toBe(false);
  });
});
