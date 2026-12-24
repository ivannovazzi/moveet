import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { tipOf } from "@/test/tip";
import { Tip, TipProvider } from "./tip";

const key = () => screen.getByRole("button", { name: "Fit" });

describe("Tip", () => {
  it("names an icon-only key, with its shortcut", async () => {
    render(
      <TipProvider>
        <Tip label="Fit network" keys="0">
          <button type="button" aria-label="Fit" />
        </Tip>
      </TipProvider>
    );
    expect(await tipOf(key())).toBe("Fit network (0)");
    // One tooltip, not two: the browser's own would follow a second later.
    expect(key()).not.toHaveAttribute("title");
  });

  it("opens under the pointer, and works without the app's provider", async () => {
    const user = userEvent.setup();
    render(
      <Tip label="Fit network">
        <button type="button" aria-label="Fit" />
      </Tip>
    );
    await user.hover(key());
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Fit network");
  });
});
