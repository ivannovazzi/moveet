import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { useStackedRow } from "./useStackedRow";

/** jsdom has no layout: each box reports the width the test gives it. */
const width = { row: 0, deck: 0, wing: 0 };
vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
  this: HTMLElement
) {
  return width[this.dataset.box as keyof typeof width] ?? 0;
});

function Row({ activity }: { activity: string }) {
  const row = useRef<HTMLDivElement>(null);
  const deck = useRef<HTMLDivElement>(null);
  const wing = useRef<HTMLDivElement>(null);
  const stacked = useStackedRow(row, deck, wing, activity);
  return (
    <div ref={row} data-box="row" data-stacked={stacked}>
      <div ref={deck} data-box="deck" style={{ maxWidth: "100%" }} />
      <div ref={wing} data-box="wing" />
    </div>
  );
}

const box = (name: string) => document.querySelector(`[data-box="${name}"]`) as HTMLElement;
const stacked = () => box("row").dataset.stacked === "true";
const resize = () => act(() => void window.dispatchEvent(new Event("resize")));

describe("useStackedRow", () => {
  afterEach(() => Object.assign(width, { row: 0, deck: 0, wing: 0 }));

  it("keeps one line while the deck and the section keys fit side by side", () => {
    Object.assign(width, { row: 580, deck: 304, wing: 188 });
    render(<Row activity="live" />);
    expect(stacked()).toBe(false);
  });

  it("puts them on two lines as soon as they would overlap", () => {
    Object.assign(width, { row: 580, deck: 304, wing: 188 });
    const { rerender } = render(<Row activity="live" />);
    // Dispatch has twice as many keys as a live run.
    width.deck = 654;
    rerender(<Row activity="mode" />);
    expect(stacked()).toBe(true);
    // A wider window takes them back to one.
    width.row = 996;
    resize();
    expect(stacked()).toBe(false);
  });

  it("leaves no measuring styles behind", () => {
    Object.assign(width, { row: 300, deck: 304, wing: 188 });
    render(<Row activity="live" />);
    expect(box("deck").getAttribute("style")).toBe("max-width: 100%;");
  });
});
