import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

/**
 * Panel switching used to go through the DOM: the palette looked the dock's
 * cluster buttons up by aria-label and clicked them (`dockControls.ts`).
 * `useDockNavigation` is lifted to `App` and handed to both surfaces now, so
 * these pin the same guarantees against the shared contract — one activation
 * lands on the target panel, and the dock's own button still closes what the
 * palette opened.
 *
 * The real `Dock` is rendered, so this fails if the palette and the dock ever
 * stop agreeing about which panel is open.
 */

vi.mock("@/utils/client", async () => {
  const { createMockClient } = await import("@/test/mocks/client");
  return {
    default: {
      ...createMockClient(),
      getClock: vi.fn().mockResolvedValue({ data: undefined }),
      setClock: vi.fn().mockResolvedValue({ data: undefined }),
      // The Session panel mounts RecordReplay, which polls generation state and
      // subscribes to its progress channels.
      getGenerateStatus: vi.fn().mockResolvedValue({ data: undefined }),
      onGenerateProgress: vi.fn(),
      offGenerateProgress: vi.fn(),
      onGenerateComplete: vi.fn(),
      offGenerateComplete: vi.fn(),
      onGenerateError: vi.fn(),
      offGenerateError: vi.fn(),
      // …and Scenarios polls its own catalogue.
      getScenarios: vi.fn().mockResolvedValue({ data: [] }),
      getScenarioStatus: vi.fn().mockResolvedValue({ data: undefined }),
      onScenarioEvent: vi.fn(() => () => {}),
      onRepeatableRun: vi.fn(() => () => {}),
      onConnectionStateChange: vi.fn(() => () => {}),
      getStartChoices: vi.fn().mockResolvedValue({ data: undefined }),
      getRepeatableRun: vi.fn().mockResolvedValue({ data: undefined }),
    },
  };
});

vi.mock("@/Controls/Adapter/adapterClient", () => ({
  getHealth: vi.fn(() => Promise.reject(new Error("offline"))),
  getConfig: vi.fn(() => Promise.reject(new Error("offline"))),
  setSource: vi.fn(),
  addSink: vi.fn(),
  removeSink: vi.fn(),
  setRealism: vi.fn(),
}));

// Imported after the mocks so the hoisted factories are in place.
import Dock from "@/Dock/Dock";
import { DispatchState } from "@/hooks/useDispatchState";
import { useDockNavigation } from "@/hooks/useDockNavigation";
import { controlsRef, setMapControlsRef } from "@/components/Map/providers/controls";
import { createDockProps, DockShell } from "@/test/dockProps";
import { createModifiers, createStartOptions } from "@/test/mocks/types";
import CommandPalette from "./CommandPalette";
import { buildCommands, type CommandDeps } from "./commands";

/** Everything `buildCommands` needs that isn't panel navigation. */
function otherDeps(): Omit<CommandDeps, "dock"> {
  return {
    running: false,
    options: createStartOptions(),
    isRecording: false,
    onStartRecording: vi.fn(),
    onStopRecording: vi.fn(),
    replayStatus: { mode: "live" },
    onPauseReplay: vi.fn(),
    onResumeReplay: vi.fn(),
    onStopReplay: vi.fn(),
    onSetReplaySpeed: vi.fn(),
    modeDescriptor: null,
    onStartMode: vi.fn(),
    dispatchState: DispatchState.BROWSE,
    assignmentCount: 0,
    hasFailedDispatches: false,
    onDispatch: vi.fn(),
    onRetryFailedDispatches: vi.fn(),
    faultsArmed: false,
    onToggleFaults: vi.fn(),
    onClearFaultState: vi.fn(),
    onCreateRandomIncident: vi.fn(),
    heatzones: { seed: vi.fn(), clearAll: vi.fn() },
    modifiers: createModifiers(),
    hasBuildings: true,
    onChangeModifiers: () => vi.fn(),
    onClearSelection: vi.fn(),
    onReset: vi.fn(),
    onShowShortcuts: vi.fn(),
  };
}

/** Stands in for `App`: one `useDockNavigation`, shared by the dock and the palette. */
function Harness() {
  const nav = useDockNavigation();
  return (
    <>
      <DockShell props={createDockProps()} navigation={nav} />
      <CommandPalette
        vehicles={[]}
        roads={[]}
        pois={[]}
        actions={buildCommands({ dock: nav, ...otherDeps() })}
        onSelectVehicle={vi.fn()}
        onSelectItem={vi.fn()}
      />
    </>
  );
}

/** Open the palette, type the action's full label, and run it. */
function runPaletteAction(label: string) {
  fireEvent.keyDown(document, { key: "k", metaKey: true });
  // Scoped to the palette: an open panel can hold comboboxes of its own (the
  // fleet assignment picker, for one).
  const input = within(screen.getByRole("dialog")).getByRole("combobox");
  fireEvent.change(input, { target: { value: label } });
  fireEvent.keyDown(input, { key: "Enter" });
}

const cluster = (name: string) => screen.getByRole("button", { name });
/** The section key carries `aria-expanded` whether or not it is open. */
const sectionButton = (name: string) => cluster(name);
/**
 * Panel surfaces stay mounted while closed, marked `aria-hidden`; role queries
 * skip hidden nodes, so this is exactly the set of *visible* panels.
 */
const openPanels = () => screen.queryAllByRole("region").map((r) => r.getAttribute("aria-label"));

describe("layer entries", () => {
  const labels = (hasBuildings: boolean) =>
    buildCommands({
      dock: { openPanel: vi.fn() } as unknown as CommandDeps["dock"],
      ...otherDeps(),
      hasBuildings,
    }).map((action) => action.label);

  it("offers buildings only on a map that has them", () => {
    expect(labels(true).filter((l) => /Buildings/.test(l))).toHaveLength(1);
    expect(labels(false).filter((l) => /Buildings/.test(l))).toEqual([]);
    expect(labels(false).filter((l) => /Speed limits/.test(l))).toHaveLength(1);
  });
});

describe("following the selected vehicle", () => {
  const entry = (follow?: CommandDeps["follow"]) =>
    buildCommands({ dock: {} as CommandDeps["dock"], ...otherDeps(), follow }).find(
      (a) => a.id === "camera-follow"
    );

  it("is offered for the vehicle that is selected, and says which way it goes", () => {
    const onToggle = vi.fn();
    expect(entry()).toBeUndefined();
    expect(entry({ name: "Truck-6", on: true, onToggle })?.label).toBe("Stop following Truck-6");
    const start = entry({ name: "Truck-6", on: false, onToggle });
    expect(start?.label).toBe("Follow Truck-6");
    void start?.run();
    expect(onToggle).toHaveBeenCalledOnce();
  });
});

describe("command palette → dock panels", () => {
  it("lands on the target panel in one activation", async () => {
    render(<Harness />);
    expect(openPanels()).toEqual([]);

    runPaletteAction("Open Monitor › Incidents");

    expect(await screen.findByRole("region", { name: "Monitor" })).toBeInTheDocument();
    expect(sectionButton("Monitor")).toHaveAttribute("aria-expanded", "true");
  });

  it("opens every section button by name, tabs included", async () => {
    render(<Harness />);

    for (const [label, panel] of [
      ["Open Fleet › Groups", "Fleet"],
      ["Open Monitor › Conditions", "Monitor"],
      ["Open Session › Scenarios", "Session"],
      ["Open Settings › Advanced", "Settings"],
      ["Open Settings › Sinks", "Settings"],
    ] as const) {
      runPaletteAction(label);
      expect(await screen.findByRole("region", { name: panel })).toBeInTheDocument();
      expect(openPanels()).toEqual([panel]);
    }
    // Tempo floats over the map and opens beside the section, not instead.
    runPaletteAction("Open Tempo panel");
    expect(await screen.findByRole("region", { name: "Tempo" })).toBeInTheDocument();
    expect(openPanels()).toHaveLength(2);
    // Opens the palette six times, and jsdom is slow at the selectors cmdk uses.
  }, 15_000);

  it("offers Reset through the app's guarded handler, and the camera's tilt", () => {
    const deps = otherDeps();
    const actions = buildCommands({ dock: {} as never, ...deps });
    actions.find((a) => a.label === "Reset simulation")?.run();
    expect(deps.onReset).toHaveBeenCalledOnce();

    const toggleTilt = vi.fn();
    setMapControlsRef({ ...controlsRef, toggleTilt });
    actions.find((a) => a.label === "Tilt map")?.run();
    expect(toggleTilt).toHaveBeenCalledOnce();
  });

  it("lands on the requested tab, not just the section", async () => {
    render(<Harness />);

    runPaletteAction("Open Monitor › Geofences");

    expect(await screen.findByRole("region", { name: "Monitor" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Geofences/ })).toHaveAttribute("aria-selected", "true");
  });

  it("is idempotent — opening the panel that is already open leaves it open", async () => {
    render(<Harness />);

    runPaletteAction("Open Monitor › Incidents");
    expect(await screen.findByRole("region", { name: "Monitor" })).toBeInTheDocument();

    runPaletteAction("Open Monitor › Incidents");

    expect(screen.getByRole("region", { name: "Monitor" })).toBeInTheDocument();
    expect(sectionButton("Monitor")).toHaveAttribute("aria-expanded", "true");
  });

  it("closes whichever panel is open", async () => {
    render(<Harness />);

    runPaletteAction("Open Settings › Source");
    expect(await screen.findByRole("region", { name: "Settings" })).toBeInTheDocument();

    runPaletteAction("Collapse dock section");

    await waitFor(() => expect(openPanels()).toEqual([]));
    expect(sectionButton("Settings")).toHaveAttribute("aria-expanded", "false");
  });

  it("shares state with the dock's buttons: collapsing the section closes it", async () => {
    render(<Harness />);

    runPaletteAction("Open Monitor › Incidents");
    expect(await screen.findByRole("region", { name: "Monitor" })).toBeInTheDocument();

    // Collapsing the section the palette expanded closes its panel — the two
    // are the same state, not two copies of it. The lit key is the collapse.
    fireEvent.click(sectionButton("Monitor"));

    await waitFor(() => expect(openPanels()).toEqual([]));
    expect(sectionButton("Monitor")).toHaveAttribute("aria-expanded", "false");
  });

  it("switches panels without reading the dock's markup", async () => {
    const querySelector = vi.spyOn(document, "querySelector");
    render(<Harness />);
    querySelector.mockClear();

    runPaletteAction("Open Fleet › List");

    expect(await screen.findByRole("region", { name: "Fleet" })).toBeInTheDocument();
    // The old bridge found the dock's cluster buttons with
    // `document.querySelector('button[aria-label="…"]')`.
    const lookups = querySelector.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("aria-label")
    );
    expect(lookups).toEqual([]);
    querySelector.mockRestore();
  });
});
