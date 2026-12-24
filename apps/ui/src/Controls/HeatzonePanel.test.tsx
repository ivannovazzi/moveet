import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Heatzone } from "@/types";
import type { HeatzoneEditor } from "@/hooks/useHeatzoneEditor";

let editor: HeatzoneEditor;
let zones: Heatzone[];

vi.mock("@/data/HeatzoneEditorContext", () => ({
  useHeatzoneEditorContext: () => editor,
}));
vi.mock("@/hooks/useHeatzones", () => ({
  useHeatzones: () => zones,
}));

import HeatzonePanel from "./HeatzonePanel";
import { ModeEntryProvider } from "@/data/ModeEntryContext";

let startMode: ReturnType<typeof vi.fn>;

/**
 * Drawing is a map mode, so the panel starts it through the shared guarded
 * entry point rather than poking the editor directly — same as the dock's
 * launcher and the keyboard shortcut do.
 */
function renderPanel(props: ComponentProps<typeof HeatzonePanel> = {}) {
  return render(
    <ModeEntryProvider value={{ start: startMode, switchMap: vi.fn() }}>
      <HeatzonePanel {...props} />
    </ModeEntryProvider>
  );
}

function makeEditor(overrides: Partial<HeatzoneEditor> = {}): HeatzoneEditor {
  return {
    mode: "idle",
    isDrawing: false,
    selectedId: null,
    draft: null,
    seedNonce: 0,
    startDraw: vi.fn(),
    stopDraw: vi.fn(),
    toggleDraw: vi.fn(),
    select: vi.fn(),
    deselect: vi.fn(),
    createFromLasso: vi.fn().mockResolvedValue(undefined),
    setDraft: vi.fn(),
    clearDraft: vi.fn(),
    commitGeometry: vi.fn().mockResolvedValue(undefined),
    setIntensity: vi.fn(),
    remove: vi.fn().mockResolvedValue(undefined),
    clearAll: vi.fn().mockResolvedValue(undefined),
    seed: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function zone(id: string, intensity: number): Heatzone {
  return {
    type: "Feature",
    properties: { id, intensity, timestamp: "2026-01-01T00:00:00Z", radius: 1 },
    geometry: { type: "Polygon", coordinates: [] },
  };
}

beforeEach(() => {
  editor = makeEditor();
  zones = [];
  startMode = vi.fn();
  vi.restoreAllMocks();
});

describe("HeatzonePanel", () => {
  it("says when the map does not draw the zones it lists, and shows them on request", async () => {
    const onShow = vi.fn();
    zones = [zone("a", 0.5)];
    const { unmount } = renderPanel({ hidden: true, onShow });
    expect(screen.getByText(/Not drawn on the map/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show on map" }));
    expect(onShow).toHaveBeenCalledOnce();
    unmount();
    renderPanel({ hidden: false, onShow });
    expect(screen.queryByText(/Not drawn on the map/)).not.toBeInTheDocument();
  });

  it("starts drawing from the Draw button", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: /draw heat zone/i }));
    expect(startMode).toHaveBeenCalledWith("draw-heatzone");
    expect(editor.startDraw).not.toHaveBeenCalled();
  });

  it("shows a Done control while drawing and stops on click", async () => {
    editor = makeEditor({ mode: "draw", isDrawing: true });
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: /done/i }));
    expect(editor.stopDraw).toHaveBeenCalledTimes(1);
  });

  it("seeds random zones", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: /seed random/i }));
    expect(editor.seed).toHaveBeenCalledTimes(1);
  });

  it("offers no Clear all when there are no zones", () => {
    renderPanel();
    expect(screen.queryByRole("button", { name: /clear all/i })).not.toBeInTheDocument();
  });

  it("clears all zones after confirmation", async () => {
    zones = [zone("hz-1", 0.5)];
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: /clear all/i }));
    expect(editor.clearAll).toHaveBeenCalledTimes(1);
  });

  it("does not clear when the confirmation is dismissed", async () => {
    zones = [zone("hz-1", 0.5)];
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: /clear all/i }));
    expect(editor.clearAll).not.toHaveBeenCalled();
  });

  it("lists zones and selects one on row click", async () => {
    zones = [zone("hz-1", 0.4), zone("hz-2", 0.8)];
    const user = userEvent.setup();
    renderPanel();
    expect(screen.getByText("Heat zone 1")).toBeInTheDocument();
    expect(screen.getByText("80% intensity")).toBeInTheDocument();
    await user.click(screen.getByText("Heat zone 2"));
    expect(editor.select).toHaveBeenCalledWith("hz-2");
  });

  it("deletes a zone from its row", async () => {
    zones = [zone("hz-1", 0.4)];
    const user = userEvent.setup();
    renderPanel();
    await user.click(screen.getByRole("button", { name: /delete heat zone 1/i }));
    expect(editor.remove).toHaveBeenCalledWith("hz-1");
  });

  it("shows an empty state with no zones", () => {
    renderPanel();
    expect(screen.getAllByText(/no heat zones/i)).not.toHaveLength(0);
  });
});
