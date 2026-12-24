import { beforeEach, describe, expect, it } from "vitest";
import { isPlainClick, noteContextMenu, notePress } from "./pointerPress";

const press = (button: number) => ({ srcEvent: { button } });

describe("isPlainClick", () => {
  beforeEach(() => notePress());

  it("accepts the primary button and an event with no button at all", () => {
    expect(isPlainClick(press(0))).toBe(true);
    expect(isPlainClick(undefined)).toBe(true);
  });

  it("refuses the secondary and middle buttons", () => {
    expect(isPlainClick(press(2))).toBe(false);
    expect(isPlainClick(press(1))).toBe(false);
  });

  it("refuses the click that ends the press a context menu opened on", () => {
    // Ctrl+click on a Mac: a primary press, a context menu, then a tap.
    noteContextMenu();
    expect(isPlainClick(press(0))).toBe(false);

    notePress();
    expect(isPlainClick(press(0))).toBe(true);
  });
});
