import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import FollowKey from "./FollowKey";

describe("FollowKey", () => {
  it("is one named toggle that says whether it is on", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<FollowKey name="Truck-6" on={false} onToggle={onToggle} />);
    const key = screen.getByRole("button", { name: "Follow Truck-6" });
    expect(key).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(key);
    expect(onToggle).toHaveBeenCalledOnce();

    rerender(<FollowKey name="Truck-6" on onToggle={onToggle} />);
    expect(screen.getByRole("button", { name: "Follow Truck-6" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("keeps the toasts off itself while it stands over the map", () => {
    const room = () => document.documentElement.style.getPropertyValue("--shell-follow");
    const { rerender, unmount } = render(<FollowKey name="A" on={false} onToggle={vi.fn()} />);
    expect(room()).not.toBe("");
    rerender(<FollowKey name="A" on={false} onToggle={vi.fn()} inBand />);
    expect(room()).toBe("");
    unmount();
    expect(room()).toBe("");
  });
});
