import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import type { Modifiers } from "@/types";
import { createModifiers } from "@/test/mocks/types";
import { tipOf } from "@/test/tip";
import userEvent from "@testing-library/user-event";
import { resetLayerNames } from "@/hooks/useLayerNames";
import { createMemoryLocalStorage } from "@/test/mocks/localStorage";

// The trail-length control writes through to the store; jsdom has no vehicles.
vi.mock("@/hooks/vehicleStore", () => ({
  vehicleStore: {
    setTrailCapacity: vi.fn(),
    getTrail: vi.fn(() => []),
    clearTrails: vi.fn(),
  },
}));

import VisibilityRail from "./VisibilityRail";
import { VISIBILITY_LAYERS } from "./visibilityLayers";
import { DENSITY_MIN_VEHICLES } from "./Vehicle/densityView";
import { vehicleStore } from "@/hooks/vehicleStore";
import { setBuildingsStatus } from "./Buildings/buildingsStatus";
import { resetSignalsStore, setSignalsStatus } from "./Signals/signalsStore";
import { densityGate } from "./Vehicle/densityGate";
import { getInsets } from "@/components/Map/mapInsets";

beforeEach(() => {
  // The Node test runtime's localStorage global throws on access.
  vi.stubGlobal("localStorage", createMemoryLocalStorage());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  act(() => {
    setBuildingsStatus("idle");
    resetSignalsStore();
    densityGate.setCovered(false);
    densityGate.reset();
    resetLayerNames();
  });
});

function renderRail(
  overrides: Partial<Modifiers> = {},
  onChange = vi.fn(() => vi.fn()),
  vehicleCount = 0
) {
  const result = render(
    <VisibilityRail
      modifiers={{ ...createModifiers(), ...overrides } as Modifiers}
      onChangeModifiers={onChange}
      hiddenVehicleTypes={new Set()}
      onToggleVehicleType={vi.fn()}
      vehicleCount={vehicleCount}
    />
  );
  return { ...result, onChange };
}

const key = (label: string) => screen.getByRole("button", { name: label });

describe("VisibilityRail", () => {
  it.each([
    ["a column on the left claims the strip it covers", 1200, 44, 68],
    ["a panel across a phone claims nothing", 390, 366, 0],
  ])("%s, for fitting the network", (_, mapWidth, railWidth, claimed) => {
    const rect = (left: number, width: number) =>
      ({ left, width, right: left + width, top: 0, bottom: 0, height: 100 }) as DOMRect;
    const measured = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        return this.hasAttribute("data-shell-grid") ? rect(100, mapWidth) : rect(112, railWidth);
      });
    const { unmount } = render(
      <div data-shell-grid>
        <VisibilityRail
          modifiers={createModifiers()}
          onChangeModifiers={() => vi.fn()}
          hiddenVehicleTypes={new Set()}
          onToggleVehicleType={vi.fn()}
          vehicleCount={0}
        />
      </div>
    );
    expect(getInsets().left).toBe(claimed);
    unmount();
    expect(getInsets().left).toBe(0);
    measured.mockRestore();
  });

  it("renders one key per layer with its name beside it, and no switches", () => {
    renderRail({ showDensity: false }); // on Auto its key carries an "A"

    for (const { label } of VISIBILITY_LAYERS) {
      expect(key(label)).toBeInTheDocument();
    }
    // A column of fourteen pictures has to be learned; the names are on until
    // the operator puts them away.
    for (const { label } of VISIBILITY_LAYERS) expect(key(label)).toHaveTextContent(label);
    expect(screen.queryAllByRole("switch")).toHaveLength(0);
  });

  it("goes back to icons alone when the names are hidden, and remembers it", async () => {
    const first = renderRail({ showDensity: false });
    await userEvent.setup().click(key("Layers: hide names"));
    const rail = () => screen.getByRole("group", { name: "Layer visibility" });
    expect(rail().textContent).toBe("");
    expect(key("Vehicles")).toBeInTheDocument();
    first.unmount();
    resetLayerNames();
    renderRail({ showDensity: false });
    expect(rail().textContent).toBe("");
    expect(key("Show layer names")).toBeInTheDocument();
  });

  it("covers the layers the old panel did, including Density and Jobs", () => {
    const labels = VISIBILITY_LAYERS.map((l) => l.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        "Network",
        "Traffic colours",
        "Vehicles",
        "Density",
        "Jobs",
        "Trails",
        "Heatmap",
        "Heat zones",
        "POIs",
        "Speed limits",
      ])
    );
  });

  it("carries the vehicle-type filters as a key seated under Vehicles", () => {
    renderRail();

    const keys = screen
      .getByRole("group", { name: "Layer visibility" })
      .querySelectorAll(":scope > * > button, :scope > button");
    const names = Array.from(keys).map((el) => el.getAttribute("aria-label"));

    expect(names).toContain("Vehicle types");
    expect(names.indexOf("Vehicle types")).toBe(names.indexOf("Vehicles") + 1);
  });

  it("reports state as aria-pressed on the key", () => {
    renderRail({ showVehicles: true, showPOIs: false });

    expect(key("Vehicles")).toHaveAttribute("aria-pressed", "true");
    expect(key("POIs")).toHaveAttribute("aria-pressed", "false");
  });

  it("has a Buildings key, off by default, that names its zoom range", async () => {
    renderRail({ showBuildings: undefined });

    expect(key("Buildings")).toHaveAttribute("aria-pressed", "false");
    expect(await tipOf(key("Buildings"))).toBe("Show Buildings (zoom 14+)");
    expect(screen.queryByTestId("rail-note")).toBeNull();
  });

  it("disables the Buildings key and says why when this map has no building data", () => {
    const { onChange } = renderRail({ showBuildings: true });
    expect(screen.queryByTestId("rail-note")).toBeNull();

    act(() => setBuildingsStatus("unavailable"));

    const note = screen.getByTestId("rail-note");
    expect(note).toHaveTextContent("No building data for this map");
    expect(key("Buildings")).toHaveAttribute("aria-describedby", note.id);
    // Not lit, since there is nothing to show, and still focusable for its reason.
    expect(key("Buildings")).toHaveAttribute("aria-pressed", "false");
    expect(key("Buildings")).toHaveAttribute("aria-disabled", "true");
    expect(key("Buildings")).not.toBeDisabled();
    fireEvent.click(key("Buildings"));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("gives the Buildings key back once there is data", async () => {
    act(() => setBuildingsStatus("unavailable"));
    const { rerender } = renderRail({ showBuildings: false });
    expect(screen.getByTestId("rail-note")).toBeInTheDocument();

    act(() => setBuildingsStatus("ready"));
    rerender(
      <VisibilityRail
        modifiers={{ ...createModifiers(), showBuildings: true } as Modifiers}
        onChangeModifiers={vi.fn(() => vi.fn())}
        hiddenVehicleTypes={new Set()}
        onToggleVehicleType={vi.fn()}
        vehicleCount={0}
      />
    );
    expect(screen.queryByTestId("rail-note")).toBeNull();
    expect(key("Buildings")).not.toHaveAttribute("aria-disabled");
    expect(await tipOf(key("Buildings"))).toBe("Hide Buildings (zoom 14+)");
  });

  it("says so when the density view came on by itself, and offers to turn it off", async () => {
    const setter = vi.fn();
    render(
      <VisibilityRail
        modifiers={{ ...createModifiers(), showDensity: undefined }}
        onChangeModifiers={() => setter}
        hiddenVehicleTypes={new Set()}
        onToggleVehicleType={vi.fn()}
        vehicleCount={10_000}
        densityAuto
      />
    );
    expect(key("Density")).toHaveAttribute("aria-pressed", "true");
    expect(await tipOf(key("Density"))).toMatch(/by itself/);
    fireEvent.click(key("Density"));
    expect(setter).toHaveBeenCalledWith(false);
  });

  it("steps the Density key through Auto, On and Off, and back to Auto", () => {
    const setter = vi.fn();
    const press = (showDensity: boolean | undefined, densityAuto = false) => {
      const { unmount } = render(
        <VisibilityRail
          modifiers={{ ...createModifiers(), showDensity }}
          onChangeModifiers={() => setter}
          hiddenVehicleTypes={new Set()}
          onToggleVehicleType={vi.fn()}
          vehicleCount={10_000}
          densityAuto={densityAuto}
        />
      );
      fireEvent.click(key("Density"));
      unmount();
      return setter.mock.lastCall?.[0];
    };
    expect(press(undefined)).toBe(true);
    expect(press(true)).toBe(false);
    expect(press(false)).toBeUndefined();
    // On by itself, the first press is for getting rid of it.
    expect(press(undefined, true)).toBe(false);
  });

  it("marks the Density key as automatic only while it is", () => {
    const { unmount } = renderRail({ showDensity: undefined }, undefined, 5000);
    const badge = screen.getByTestId("density-auto-badge");
    expect(key("Density")).toHaveAttribute("aria-describedby", badge.id);
    expect(badge).toHaveTextContent(/automatic/i);
    unmount();
    renderRail({ showDensity: false }, undefined, 5000);
    expect(screen.queryByTestId("density-auto-badge")).toBeNull();
  });

  it("lets its badges grow with the text in them", () => {
    renderRail({ showDensity: undefined }, undefined, 5000);
    // A height in pixels cut the letter off once the browser's text was larger.
    expect(screen.getByTestId("density-auto-badge").className).not.toMatch(/\bh-\[[\d.]+px\]/);
  });

  it("says to zoom out when Density is on and the camera is too close for it", () => {
    renderRail({ showDensity: true }, undefined, 5000);
    expect(screen.queryByTestId("rail-note")).toBeNull();
    act(() => {
      densityGate.update(true, 17, 5000, { vehicles: 0, perSpot: 0 });
    });
    const note = screen.getByTestId("rail-note");
    expect(note).toHaveTextContent("Zoom out to see density");
    expect(key("Density")).toHaveAttribute("aria-describedby", note.id);
    expect(key("Density").className).toContain("opacity-55");
  });

  it("says on the Vehicles key when the density view stands in for them", () => {
    renderRail({ showVehicles: true }, undefined, 3000);
    expect(key("Vehicles")).not.toHaveAttribute("aria-describedby");
    densityGate.setCovered(true);
    act(() => void densityGate.update(true, 10, 3000, { vehicles: 3000, perSpot: 9 }));
    const note = screen.getByText(/drawn as density/i);
    expect(key("Vehicles")).toHaveAttribute("aria-describedby", note.id);
    expect(key("Vehicles")).toHaveAttribute("aria-pressed", "true");
    expect(key("Vehicles")).toHaveClass("opacity-55");
    act(() => void densityGate.update(true, 17, 3000, { vehicles: 3000, perSpot: 9 }));
    expect(key("Vehicles")).not.toHaveAttribute("aria-describedby");
  });

  it("has a Signals key, on unless switched off, that says why nothing is drawn", async () => {
    const { unmount } = renderRail({ showSignals: undefined });
    expect(key("Signals")).toHaveAttribute("aria-pressed", "true");
    expect(await tipOf(key("Signals"))).toBe("Hide Signals (zoom 12+)");
    act(() => setSignalsStatus("none"));
    expect(screen.getByTestId("rail-note")).toHaveTextContent("No traffic signals on this map");
    act(() => setSignalsStatus("simple"));
    expect(screen.getByTestId("rail-note")).toHaveTextContent(/realistic traffic model/);
    unmount();

    renderRail({ showSignals: false });
    expect(key("Signals")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("rail-note")).toBeNull();
  });

  it("draws its icons in full-strength ink, not a faded one", () => {
    renderRail();
    for (const button of screen.getAllByRole("button")) {
      expect(button.className).not.toMatch(/(^| )text-muted-foreground\/\d+/);
    }
  });

  it("reads an absent optional modifier as off", () => {
    renderRail({ showDensity: undefined, showJobs: undefined });

    expect(key("Density")).toHaveAttribute("aria-pressed", "false");
    expect(key("Jobs")).toHaveAttribute("aria-pressed", "false");
  });

  it("routes a press through onChangeModifiers(key) with the flipped value", () => {
    const setter = vi.fn();
    const onChange = vi.fn(() => setter);
    renderRail({ showDensity: undefined }, onChange);

    fireEvent.click(key("Density"));

    expect(onChange).toHaveBeenCalledWith("showDensity");
    expect(setter).toHaveBeenCalledWith(true);
  });

  it("turns a lit layer back off", () => {
    const setter = vi.fn();
    const onChange = vi.fn(() => setter);
    renderRail({ showHeatmap: true }, onChange);

    fireEvent.click(key("Heatmap"));

    expect(onChange).toHaveBeenCalledWith("showHeatmap");
    expect(setter).toHaveBeenCalledWith(false);
  });

  it("does not place itself — the shell's left column does", () => {
    renderRail();
    const rail = screen.getByRole("group", { name: "Layer visibility" });
    // `bottom-above-dock` encoded the dock's height as a constant here. The
    // dock is a grid track now, so the floor the rail stands on is measured
    // rather than declared (see `ShellGrid`).
    expect(rail.className).not.toContain("absolute");
    expect(rail.className).not.toContain("bottom-above-dock");
    expect(rail.className).not.toContain("top-1/2");
    expect(rail.className).not.toContain("-translate-y-1/2");
  });

  it("is the same height whichever keys are lit — badges never reflow the rail", () => {
    const rail = () => screen.getByRole("group", { name: "Layer visibility" });
    const keyRows = () => rail().querySelectorAll(":scope > div").length;

    const { unmount } = renderRail();
    const quiet = keyRows();
    unmount();

    // Trails on (trail-length badge) and Density lit but starved (threshold
    // badge) — the two states that used to grow the column.
    renderRail(
      { showBreadcrumbs: true, showDensity: true },
      vi.fn(() => vi.fn()),
      20
    );

    expect(keyRows()).toBe(quiet);
    for (const chip of [
      screen.getByRole("button", { name: "Trail length" }),
      screen.getByTestId("density-threshold-chip"),
    ]) {
      // Positioned on their key, so they occupy no row of their own.
      expect(chip.className).toContain("absolute");
      expect(chip.parentElement?.querySelector(":scope > button")).toBeTruthy();
    }
  });

  describe("density threshold", () => {
    it("says what a lit-but-inert Density key is waiting for", async () => {
      renderRail(
        { showDensity: true },
        vi.fn(() => vi.fn()),
        20
      );

      const chip = screen.getByTestId("density-threshold-chip");
      expect(chip).toHaveTextContent(`${DENSITY_MIN_VEHICLES}+`);
      // A corner badge on the key, not a row under it: in the flow it pushed
      // every key below Density down ~17px the moment the fleet dipped.
      expect(chip.className).toContain("absolute");
      // The shorthand is spelled out for anyone who can't see the dimmed key.
      expect(chip).toHaveTextContent(`needs ${DENSITY_MIN_VEHICLES}+ vehicles, 20 now`);

      const densityKey = key("Density");
      expect(await tipOf(densityKey)).toBe(
        `Density — needs ${DENSITY_MIN_VEHICLES}+ vehicles (20 now)`
      );
      // The chip *is* the description, rather than a second copy of the text.
      expect(densityKey.getAttribute("aria-describedby")).toBe(chip.id);
      expect(chip.id).not.toBe("");
      // The layer is on; it is the data that hasn't arrived.
      expect(densityKey).toHaveAttribute("aria-pressed", "true");
      expect(densityKey.className).toContain("opacity-55");
    });

    it("drops the hint once the fleet is big enough for the plate to draw", async () => {
      renderRail(
        { showDensity: true },
        vi.fn(() => vi.fn()),
        250
      );

      expect(screen.queryByTestId("density-threshold-chip")).toBeNull();
      expect(await tipOf(key("Density"))).toBe("Density on (press for off)");
      expect(key("Density")).not.toHaveAttribute("aria-describedby");
    });

    it("says nothing about the threshold while Density is off", async () => {
      renderRail(
        { showDensity: false },
        vi.fn(() => vi.fn()),
        20
      );

      expect(screen.queryByTestId("density-threshold-chip")).toBeNull();
      expect(await tipOf(key("Density"))).toBe("Density off (press for automatic)");
    });
  });

  describe("trail length", () => {
    it("offers no trail-length control while Trails is off", () => {
      renderRail({ showBreadcrumbs: false });

      expect(screen.queryByRole("button", { name: "Trail length" })).not.toBeInTheDocument();
      expect(screen.queryByRole("slider", { name: /trail length/i })).not.toBeInTheDocument();
    });

    it("shows the length chip while Trails is on, slider only once opened", () => {
      renderRail({ showBreadcrumbs: true });

      const chip = screen.getByRole("button", { name: "Trail length" });
      expect(chip).toHaveTextContent("60");
      expect(chip.className).toContain("absolute");
      expect(screen.queryByRole("slider", { name: /trail length/i })).not.toBeInTheDocument();

      fireEvent.click(chip);

      expect(screen.getByRole("slider", { name: /trail length/i })).toBeInTheDocument();
      expect(chip).toHaveAttribute("aria-expanded", "true");
    });

    it("closes the popover when Trails is switched off", () => {
      const { rerender } = renderRail({ showBreadcrumbs: true });
      fireEvent.click(screen.getByRole("button", { name: "Trail length" }));
      expect(screen.getByRole("slider", { name: /trail length/i })).toBeInTheDocument();

      rerender(
        <VisibilityRail
          modifiers={{ ...createModifiers(), showBreadcrumbs: false } as Modifiers}
          onChangeModifiers={vi.fn(() => vi.fn())}
          hiddenVehicleTypes={new Set()}
          onToggleVehicleType={vi.fn()}
          vehicleCount={0}
        />
      );

      expect(screen.queryByRole("slider", { name: /trail length/i })).not.toBeInTheDocument();
    });

    it("debounces trail-length commits to the vehicle store", () => {
      vi.useFakeTimers();
      renderRail({ showBreadcrumbs: true });
      fireEvent.click(screen.getByRole("button", { name: "Trail length" }));

      // The mount initializer applies the stored capacity once — ignore it.
      vi.mocked(vehicleStore.setTrailCapacity).mockClear();

      const slider = screen.getByRole("slider", { name: /trail length/i });
      fireEvent.keyDown(slider, { key: "ArrowRight" }); // 60 → 70

      expect(vehicleStore.setTrailCapacity).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(200);
      });

      expect(vehicleStore.setTrailCapacity).toHaveBeenCalledTimes(1);
      expect(vehicleStore.setTrailCapacity).toHaveBeenCalledWith(70);
      expect(localStorage.getItem("trailLength")).toBe("70");
    });

    it("flushes a pending trail-length change on unmount", () => {
      vi.useFakeTimers();
      const { unmount } = renderRail({ showBreadcrumbs: true });
      fireEvent.click(screen.getByRole("button", { name: "Trail length" }));

      vi.mocked(vehicleStore.setTrailCapacity).mockClear();

      fireEvent.keyDown(screen.getByRole("slider", { name: /trail length/i }), {
        key: "ArrowRight",
      });

      unmount();

      expect(vehicleStore.setTrailCapacity).toHaveBeenCalledTimes(1);
      expect(vehicleStore.setTrailCapacity).toHaveBeenCalledWith(70);
    });
  });
});
