import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import MapInstruments from "./MapInstruments";

vi.mock("@/Zoom", () => ({ default: () => <button type="button">Zoom in</button> }));

const LAYERS = (
  <>
    {/* First in the document and hidden on a phone, where it cannot take the focus. */}
    <button type="button">Hide names</button>
    <button type="button" aria-pressed>
      Network
    </button>
  </>
);

function renderInstruments(layers = LAYERS) {
  const onEscape = vi.fn();
  render(
    <div onKeyDown={onEscape}>
      <MapInstruments layers={layers} legends={<div data-testid="legends">Traffic</div>} />
    </div>
  );
  return { key: screen.getByRole("button", { name: "Layers" }), onEscape };
}

describe("MapInstruments", () => {
  it("keeps the layers and the legends mounted while they are folded", () => {
    const { key } = renderInstruments();
    expect(key).toHaveAttribute("aria-expanded", "false");
    // The overlays draw their legends into the column, so it has to exist.
    expect(screen.getByTestId("legends")).toBeInTheDocument();
    expect(document.getElementById(key.getAttribute("aria-controls") ?? "")).toHaveClass(
      "phone:hidden"
    );
  });

  it("moves the focus to the layers when they open", async () => {
    const { key } = renderInstruments();
    fireEvent.click(key);
    expect(key).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(screen.getByRole("button", { name: "Network" })).toHaveFocus());
  });

  it("closes on Escape, gives the focus back and lets nothing else close", () => {
    const { key, onEscape } = renderInstruments();
    fireEvent.click(key);
    fireEvent.keyDown(screen.getByRole("button", { name: "Network" }), { key: "Escape" });
    expect(key).toHaveAttribute("aria-expanded", "false");
    expect(key).toHaveFocus();
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("lets what is open inside the layers close first", () => {
    const { key, onEscape } = renderInstruments(
      <button type="button" aria-expanded>
        Vehicle types
      </button>
    );
    fireEvent.click(key);
    fireEvent.keyDown(screen.getByRole("button", { name: "Vehicle types" }), { key: "Escape" });
    expect(key).toHaveAttribute("aria-expanded", "true");
    expect(onEscape).toHaveBeenCalledOnce();
  });

  it("leaves Escape alone while folded", () => {
    const { key, onEscape } = renderInstruments();
    fireEvent.keyDown(key, { key: "Escape" });
    expect(onEscape).toHaveBeenCalledOnce();
  });
});
