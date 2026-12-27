import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Range } from "./index";

describe("Range", () => {
  it("renders slider with label", () => {
    render(<Range label="Accel:" value={5} min={1} max={10} onChange={() => {}} />);
    expect(screen.getByText("Accel:")).toBeInTheDocument();
    expect(screen.getByRole("slider")).toBeInTheDocument();
  });

  it("has correct aria-valuenow", () => {
    render(<Range label="Speed:" value={7} min={0} max={10} onChange={() => {}} />);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "7");
  });

  it("has correct aria-valuemin and aria-valuemax", () => {
    render(<Range label="Speed:" value={5} min={1} max={10} onChange={() => {}} />);
    const slider = screen.getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuemin", "1");
    expect(slider).toHaveAttribute("aria-valuemax", "10");
  });

  it("shows the current value as text", () => {
    render(<Range label="Speed:" value={7} min={0} max={10} onChange={() => {}} />);
    // The range value is displayed as text next to the label
    expect(screen.getByText("7")).toBeInTheDocument();
  });
});
