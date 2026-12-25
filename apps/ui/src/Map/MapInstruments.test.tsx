import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import MapInstruments from "./MapInstruments";

vi.mock("@/Zoom", () => ({ default: () => <button type="button">Zoom in</button> }));

const LAYERS = (
  <div role="group" aria-label="Layer visibility" tabIndex={-1}>
    <button type="button">Network</button>
  </div>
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
  it("keeps the keys at the foot of a narrow map, with or without legends", () => {
    render(<MapInstruments layers={<div data-testid="keys" />} legends={null} />);
    expect(screen.getByTestId("keys").parentElement?.parentElement).toHaveClass(
      "map-narrow:mt-auto"
    );
  });

  it("folds the layers away and leaves the legends", () => {
    const { key } = renderInstruments();
    expect(key).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("legends").parentElement).not.toHaveClass("phone:hidden");
    expect(document.getElementById(key.getAttribute("aria-controls") ?? "")).toHaveClass(
      "phone:hidden"
    );
  });

  it("moves the focus to the layers when they open", async () => {
    const { key } = renderInstruments();
    fireEvent.click(key);
    expect(key).toHaveAttribute("aria-expanded", "true");
    await waitFor(() =>
      expect(screen.getByRole("group", { name: "Layer visibility" })).toHaveFocus()
    );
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
