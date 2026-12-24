import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDockNavigation } from "./useDockNavigation";
import { useEmptyInspectorClose } from "./useEmptyInspectorClose";

function setup() {
  return renderHook(
    ({ selected }: { selected: boolean }) => {
      const navigation = useDockNavigation();
      useEmptyInspectorClose(selected, navigation);
      return navigation;
    },
    { initialProps: { selected: true } }
  );
}

describe("useEmptyInspectorClose", () => {
  it("closes the Inspect view with the selection it was showing", () => {
    const { result, rerender } = setup();
    act(() => result.current.open("inspect"));
    rerender({ selected: false });
    expect(result.current.expanded).toBeNull();
  });

  it("leaves every other section open", () => {
    const { result, rerender } = setup();
    act(() => result.current.open("fleet"));
    rerender({ selected: false });
    expect(result.current.expanded).toBe("fleet");
  });

  it("stays open while something is selected", () => {
    const { result, rerender } = setup();
    act(() => result.current.open("inspect"));
    rerender({ selected: true });
    expect(result.current.expanded).toBe("inspect");
  });
});
