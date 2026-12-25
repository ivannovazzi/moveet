import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { announceMapTarget, getInsets, resetInsets } from "@/components/Map/mapInsets";
import { setStaleSince } from "@/hooks/staleData";
import Console from "./Console";
import { lowSheetCover } from "./useConsoleSize";
import {
  clampConsoleWidth,
  CONSOLE_DEFAULT_WIDTH,
  CONSOLE_MIN_WIDTH,
  MAP_MIN_WIDTH,
  maxConsoleWidth,
  SHEET_BELOW,
} from "./useConsoleSize";

function renderConsole(props: Partial<React.ComponentProps<typeof Console>> = {}) {
  return render(
    <Console open title="Monitor" onClose={vi.fn()} {...props}>
      <div>panel body</div>
    </Console>
  );
}

const handle = () => screen.getByRole("separator", { name: "Resize console" });
const surface = () => screen.getByRole("region", { name: "Monitor" });

/** jsdom fires no pointer events of its own; drive the listeners directly. */
function drag(toClientX: number) {
  fireEvent.pointerDown(handle(), { pointerId: 1 });
  act(() => {
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: toClientX }));
  });
  act(() => {
    window.dispatchEvent(new MouseEvent("pointerup"));
  });
}

describe("the console's width", () => {
  it("clamps to a usable band rather than to the window", () => {
    // Below the minimum the vehicle list's rows start wrapping; above the
    // maximum the map stops being the thing you are working on.
    expect(clampConsoleWidth(100, 1600)).toBe(CONSOLE_MIN_WIDTH);
    expect(clampConsoleWidth(1500, 1600)).toBe(maxConsoleWidth(1600));
    expect(clampConsoleWidth(500, 1600)).toBe(500);
  });

  it("keeps the minimum even on a window too narrow to honour the maximum", () => {
    // 55% of 400px is 220px, which is narrower than anything in the console can
    // render. The minimum wins and the console overflows instead of collapsing.
    expect(maxConsoleWidth(400)).toBe(CONSOLE_MIN_WIDTH);
  });

  it("opens at the default width, and survives a reload at the dragged one", () => {
    const { unmount } = renderConsole();
    expect(surface().style.width).toBe(`${CONSOLE_DEFAULT_WIDTH}px`);

    // The console is flush with the window's right edge, so its width is the
    // distance from the pointer to that edge.
    drag(window.innerWidth - 500);
    expect(surface().style.width).toBe("500px");

    unmount();
    renderConsole();
    expect(surface().style.width).toBe("500px");
  });

  it("goes back to the default on a double-click of the handle", () => {
    renderConsole();
    drag(window.innerWidth - 520);
    expect(surface().style.width).toBe("520px");

    fireEvent.doubleClick(handle());
    expect(surface().style.width).toBe(`${CONSOLE_DEFAULT_WIDTH}px`);
  });

  it("gives the width back when the window shrinks past its share", () => {
    const originalWidth = window.innerWidth;
    renderConsole();
    drag(window.innerWidth - 500);
    expect(surface().style.width).toBe("500px");

    act(() => {
      window.innerWidth = 800;
      window.dispatchEvent(new Event("resize"));
    });

    // 500px of an 800px window would leave the map a sliver.
    expect(Number.parseInt(surface().style.width, 10)).toBe(maxConsoleWidth(800));
    window.innerWidth = originalWidth;
  });
});

describe("the console on a narrow window", () => {
  const originalWidth = window.innerWidth;
  const resizeTo = (width: number) =>
    act(() => {
      window.innerWidth = width;
      window.dispatchEvent(new Event("resize"));
    });
  afterEach(() => {
    window.innerWidth = originalWidth;
    resetInsets();
  });

  it("leaves the map enough room for the search bar and the dock", () => {
    // The dock's live keys are 304px and the shell's margins 24px. A share of
    // the window alone does not know that.
    expect(maxConsoleWidth(768)).toBe(768 - MAP_MIN_WIDTH);
    // On a wide window the share is still what limits it.
    expect(maxConsoleWidth(1600)).toBe(880);
  });

  it("gets its width back when the window does", () => {
    renderConsole();
    drag(window.innerWidth - 500);
    resizeTo(800);
    expect(surface().style.width).toBe(`${maxConsoleWidth(800)}px`);
    resizeTo(originalWidth);
    expect(surface().style.width).toBe("500px");
    expect(window.localStorage.getItem("moveet.console.width")).toBe("500");
  });

  it.each([
    // The dock (140), the header and the heads of the list (212), and two rows of 40.
    ["a small phone", 640, 140 + 212 + 80],
    ["a usual one", 844, 844 * 0.55],
  ])("shows the first rows of a list on %s before it is expanded", (_name, height, needed) => {
    expect(lowSheetCover(height)).toBeGreaterThanOrEqual(Math.floor(needed));
    expect(lowSheetCover(height)).toBeLessThan(height * 0.75);
  });

  it("becomes a sheet over the map, and tells the camera", () => {
    window.innerWidth = 390;
    window.innerHeight = 844;
    renderConsole();
    expect(surface()).toHaveAttribute("data-layout", "sheet");
    expect(surface().className).toContain("console-sheet");
    // Nothing to resize on a full-width surface.
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    // More than half of the window, and never so much that the map is a strip.
    expect(getInsets().bottom).toBe(464);
  });

  const phone = () => {
    window.innerWidth = 390;
    window.innerHeight = 844;
    renderConsole();
  };

  it("opens low, and grows on request", async () => {
    phone();
    expect(surface()).not.toHaveAttribute("data-tall");
    await userEvent.click(screen.getByRole("button", { name: "Expand panel" }));
    expect(surface()).toHaveAttribute("data-tall");
    await userEvent.click(screen.getByRole("button", { name: "Show more of the map" }));
    expect(surface()).not.toHaveAttribute("data-tall");
  });

  it("follows a swipe on its header", () => {
    phone();
    const title = screen.getByRole("heading", { name: "Monitor" });
    const swipe = (from: number, to: number) => {
      fireEvent(title, new MouseEvent("pointerdown", { bubbles: true, clientY: from }));
      fireEvent(title, new MouseEvent("pointerup", { bubbles: true, clientY: to }));
    };
    swipe(400, 390);
    expect(surface()).not.toHaveAttribute("data-tall");
    swipe(400, 300);
    expect(surface()).toHaveAttribute("data-tall");
    swipe(120, 300);
    expect(surface()).not.toHaveAttribute("data-tall");
  });

  it("comes down for what the camera goes to, which aims as if it had", async () => {
    phone();
    await userEvent.click(screen.getByRole("button", { name: "Expand panel" }));
    expect(getInsets().bottom).toBe(464);
    act(() => announceMapTarget());
    expect(surface()).not.toHaveAttribute("data-tall");
  });

  it("stays beside the map from 640px up", () => {
    window.innerWidth = SHEET_BELOW;
    renderConsole();
    expect(screen.queryByRole("button", { name: "Expand panel" })).not.toBeInTheDocument();
    expect(surface()).toHaveAttribute("data-layout", "docked");
    expect(getInsets().bottom).toBe(0);
  });
});

describe("resizing the console by keyboard", () => {
  it("reports its width as the separator's value", () => {
    renderConsole();
    expect(handle()).toHaveAttribute("aria-orientation", "vertical");
    expect(handle()).toHaveAttribute("aria-controls", "console-panel");
    expect(handle()).toHaveAttribute("aria-valuemin", String(CONSOLE_MIN_WIDTH));
    expect(handle()).toHaveAttribute("aria-valuemax", String(maxConsoleWidth(window.innerWidth)));
    expect(handle()).toHaveAttribute("aria-valuenow", String(CONSOLE_DEFAULT_WIDTH));
  });

  it("moves with the arrow keys, and to its limits with Home and End", async () => {
    const user = userEvent.setup();
    renderConsole();
    act(() => handle().focus());
    // The handle is the console's left edge, so left makes it wider.
    await user.keyboard("{ArrowLeft}");
    const wider = Number.parseInt(surface().style.width, 10);
    expect(wider).toBeGreaterThan(CONSOLE_DEFAULT_WIDTH);
    await user.keyboard("{ArrowRight}");
    expect(surface().style.width).toBe(`${CONSOLE_DEFAULT_WIDTH}px`);
    await user.keyboard("{Home}");
    expect(surface().style.width).toBe(`${CONSOLE_MIN_WIDTH}px`);
    await user.keyboard("{End}");
    expect(surface().style.width).toBe(`${maxConsoleWidth(window.innerWidth)}px`);
  });
});

describe("the console without a connection", () => {
  it("dates what it is showing", () => {
    renderConsole();
    expect(surface()).not.toHaveTextContent("Not live");
    act(() => setStaleSince(new Date(2026, 0, 5, 14, 3, 9).getTime()));
    expect(surface()).toHaveTextContent("Not live. Last update 14:03:09");
    act(() => setStaleSince(null));
    expect(surface()).not.toHaveTextContent("Not live");
  });
});

describe("the console's body as a tab panel", () => {
  it("is labelled by the selected tab", () => {
    renderConsole({
      tabs: (
        <button type="button" role="tab" id="console-tab-events">
          Events
        </button>
      ),
      tabId: "console-tab-events",
    });
    expect(screen.getByRole("tabpanel", { name: "Events" })).toHaveTextContent("panel body");
  });

  it("is a plain container for a section with one view", () => {
    renderConsole();
    expect(screen.queryByRole("tabpanel")).not.toBeInTheDocument();
  });
});

describe("the console as a surface", () => {
  it("takes layout space rather than floating over the map", () => {
    renderConsole();
    // The whole reason it cannot overlap anything: it is a flex child beside
    // the map, not an absolutely-positioned box on top of it.
    expect(surface().className).not.toContain("absolute");
    expect(surface().className).not.toContain("fixed");
    expect(surface().className).toContain("shrink-0");
  });

  it("renders nothing at all when closed", () => {
    renderConsole({ open: false });
    // Not a zero-width container: that would still be a flex child carrying a
    // border, and a 1px seam down the right of the map.
    expect(screen.queryByRole("region", { name: "Monitor" })).not.toBeInTheDocument();
    expect(screen.queryByText("panel body")).not.toBeInTheDocument();
  });

  it("names itself and its close control after what it is showing", () => {
    renderConsole({ title: "Session" });
    expect(screen.getByRole("region", { name: "Session" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close Session" })).toBeInTheDocument();
  });

  it("closes from its own header", async () => {
    const onClose = vi.fn();
    renderConsole({ onClose });
    fireEvent.click(screen.getByRole("button", { name: "Close Monitor" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
