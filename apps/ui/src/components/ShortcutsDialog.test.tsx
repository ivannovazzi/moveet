import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { type GlobalKeyContext, keyActionFor, MODE_SHORTCUTS } from "@/hooks/useInteractionMode";
import { SHORTCUT_GROUPS } from "@/lib/shortcuts";
import ShortcutsDialog from "./ShortcutsDialog";

const browse: GlobalKeyContext = {
  modeKind: "browse",
  canConfirmMode: false,
  hasSelection: true,
  panelOpen: true,
  overlayOpen: false,
};

describe("ShortcutsDialog", () => {
  it("lists every shortcut with its key", () => {
    render(<ShortcutsDialog open onOpenChange={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    for (const { shortcuts } of SHORTCUT_GROUPS) {
      for (const { label } of shortcuts) {
        expect(within(dialog).getByText(label)).toBeInTheDocument();
      }
    }
  });

  it("lists only keys the dispatcher answers, and every mode it can start", () => {
    const listed = SHORTCUT_GROUPS.flatMap((g) => g.shortcuts).filter((s) => s.press);
    expect(listed.length).toBeGreaterThan(10);
    for (const { press, label } of listed) {
      expect(`${label}: ${keyActionFor(press as string, browse)}`).not.toContain("none");
    }
    const pressed = listed.map((s) => s.press);
    for (const key of Object.keys(MODE_SHORTCUTS)) expect(pressed).toContain(key);
  });
});
