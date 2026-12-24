import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SectionTabs from "@/Dock/SectionTabs";
import { DOCK_SECTIONS } from "@/Dock/dockSections";
import { PanelTabStrip, SegTabs } from "@/Dock/DockPanelKit";

const monitor = DOCK_SECTIONS.find((s) => s.id === "monitor");
if (!monitor) throw new Error("no monitor section");
const tab = (name: string) => screen.getByRole("tab", { name });
const tabs = [
  { id: "a", value: "a", label: "A" },
  { id: "b", value: "b", label: "B" },
  { id: "c", value: "c", label: "C" },
] as const;

describe.each([
  [
    "SegTabs",
    (onChange: (v: string) => void) => <SegTabs tabs={[...tabs]} value="b" onChange={onChange} />,
  ],
  [
    "PanelTabStrip",
    (onChange: (v: string) => void) => (
      <PanelTabStrip tabs={[...tabs]} value="b" onChange={onChange} />
    ),
  ],
])("%s by keyboard", (_name, strip) => {
  it("is one tab stop, on the selected tab", async () => {
    const user = userEvent.setup();
    render(
      <>
        {strip(vi.fn())}
        <button type="button">after</button>
      </>
    );
    await user.tab();
    expect(tab("B")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "after" })).toHaveFocus();
  });

  it("moves with the arrows, Home and End, and selects on Enter", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(strip(onChange));
    await user.tab();
    await user.keyboard("{ArrowRight}");
    expect(tab("C")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(tab("A")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(tab("C")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(tab("A")).toHaveFocus();
    await user.keyboard("{End}");
    expect(tab("C")).toHaveFocus();
    // Moving is not choosing: some tabs start a map mode or a fetch.
    expect(onChange).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("c");
  });
});

describe("SectionTabs", () => {
  it("wraps instead of hiding the views that do not fit", () => {
    render(<SectionTabs section={monitor} activeTab="events" badges={{}} onSelectTab={vi.fn()} />);
    const list = screen.getByRole("tablist");
    expect(list.className).toContain("flex-wrap");
    expect(list.className).not.toContain("overflow-x-auto");
  });

  it("points every view at the console's body", () => {
    render(<SectionTabs section={monitor} activeTab="events" badges={{}} onSelectTab={vi.fn()} />);
    expect(tab("Events")).toHaveAttribute("tabindex", "0");
    expect(tab("Conditions")).toHaveAttribute("tabindex", "-1");
    // Only the shown view's panel exists, so only its tab can control one.
    expect(tab("Events")).toHaveAttribute("aria-controls", "console-view");
    expect(tab("Conditions")).not.toHaveAttribute("aria-controls");
  });
});
