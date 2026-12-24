import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/utils/client", async () => {
  const { createMockClient } = await import("@/test/mocks/client");
  return {
    default: {
      ...createMockClient(),
      getClock: vi.fn().mockResolvedValue({ data: undefined }),
      getGenerateStatus: vi.fn().mockResolvedValue({ data: undefined }),
      onGenerateProgress: vi.fn(),
      offGenerateProgress: vi.fn(),
      onGenerateComplete: vi.fn(),
      offGenerateComplete: vi.fn(),
      onGenerateError: vi.fn(),
      offGenerateError: vi.fn(),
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
import { createDockProps, DockShell, type DockShellProps } from "@/test/dockProps";
import { useDockNavigation } from "@/hooks/useDockNavigation";
import { DOCK_SECTIONS, dockSection, INSPECT_SECTION } from "@/Dock/dockSections";
import { createPOI, createVehicle } from "@/test/mocks/types";

/**
 * Selection is a section of the console like any other — it just has no key on
 * the dock's wing, because it is where you already are rather than a place you
 * decide to go.
 */
function renderWithInspect(overrides: Partial<DockShellProps> = {}) {
  function Harness() {
    const navigation = useDockNavigation();
    return (
      <div>
        <button type="button" onClick={() => navigation.open("inspect")}>
          select something
        </button>
        <DockShell props={createDockProps(overrides)} navigation={navigation} />
      </div>
    );
  }
  return render(<Harness />);
}

const open = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "select something" }));

describe("the Inspect section", () => {
  it("is a section the console can show, but not a key on the wing", () => {
    // A key for it would be lit-and-empty for most of a run, so it opens
    // because something was selected and never because it was pressed.
    expect(DOCK_SECTIONS.map((s) => s.id)).toEqual(["fleet", "monitor", "session", "settings"]);
    expect(dockSection("inspect")).toBe(INSPECT_SECTION);
  });

  it("opens on what the map has selected, and titles itself after it", async () => {
    const user = userEvent.setup();
    renderWithInspect({ inspector: { vehicle: createVehicle({ id: "v1", name: "Van 12" }) } });

    await open(user);

    // The console's header names the vehicle, not the section: "Van 12" is the
    // answer to why the view is open at all.
    expect(screen.getByRole("region", { name: "Van 12" })).toBeInTheDocument();
    expect(screen.getByText("v1")).toBeInTheDocument();
  });

  it("offers no tab strip, having one view", async () => {
    const user = userEvent.setup();
    renderWithInspect({ inspector: { poi: createPOI({ id: "p1", name: "Depot" }) } });

    await open(user);

    // A lone tab that is always selected reads as a button that does nothing.
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByRole("region", { name: "Depot" })).toBeInTheDocument();
  });

  it("stays open when the selection is cleared", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithInspect({
      inspector: { vehicle: createVehicle({ id: "v1", name: "Van 12" }) },
    });

    await open(user);
    expect(screen.getByRole("region", { name: "Van 12" })).toBeInTheDocument();

    // Escape clears the selection. The console has no other view to fall back
    // to, and a surface that vanished from under the operator would read as a
    // bug — so the section is the one allowed to render empty.
    rerender(<div />);
    renderWithInspect({ inspector: {} });
    await open(user);
    // Named for the section, with an empty body: the header is the message.
    const panel = screen.getByRole("region", { name: "Inspect" });
    expect(within(panel).getByRole("region", { name: "Inspector" })).toBeEmptyDOMElement();
  });

  it("closes from the console's own header, like any other section", async () => {
    const user = userEvent.setup();
    renderWithInspect({ inspector: { vehicle: createVehicle({ name: "Van 12" }) } });

    await open(user);
    await user.click(screen.getByRole("button", { name: "Close Van 12" }));

    expect(screen.queryByRole("region", { name: "Van 12" })).not.toBeInTheDocument();
  });
});

describe("keyboard focus between the dock's keys and the console", () => {
  const key = () => screen.getByRole("button", { name: /^Monitor/ });
  const tab = (name: string) => screen.getByRole("tab", { name });

  function setup() {
    window.localStorage.clear();
    renderWithInspect();
    return userEvent.setup();
  }

  it("goes to the open tab when a section is opened by key", async () => {
    const user = setup();
    key().focus();
    await user.keyboard("{Enter}");
    await vi.waitFor(() => expect(tab("Incidents")).toHaveFocus());

    // The same when the console only changes section.
    screen.getByRole("button", { name: /^Session/ }).focus();
    await user.keyboard("{Enter}");
    await vi.waitFor(() => expect(tab("Recordings")).toHaveFocus());
  });

  it("stays on the key when it was clicked", async () => {
    const user = setup();
    await user.click(key());
    await screen.findByRole("tab", { name: "Incidents" });
    expect(key()).toHaveFocus();
  });

  it("goes back to the key when the console closes under a tab", async () => {
    const user = setup();
    await user.click(key());
    (await screen.findByRole("tab", { name: "Incidents" })).focus();
    // Any way of closing it: the harness has no keyboard dispatcher.
    screen
      .getByRole("button", { name: "Close Monitor" })
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(key()).toHaveFocus());
  });
});

describe("keyboard focus between the vehicle list and Inspect", () => {
  const vehicles = [
    createVehicle({ id: "v1", name: "Van 1", visible: true }),
    createVehicle({ id: "v2", name: "Van 2", visible: true }),
  ];

  function Shell() {
    const navigation = useDockNavigation();
    const [selected, select] = useState<string>();
    const props = createDockProps({
      vehicles,
      onSelectVehicle: (id) => {
        select(id);
        navigation.open("inspect");
      },
      inspector: { vehicle: vehicles.find((v) => v.id === selected) },
    });
    return <DockShell props={props} navigation={navigation} />;
  }

  async function openList() {
    window.localStorage.clear();
    const user = userEvent.setup();
    render(<Shell />);
    await user.click(screen.getByRole("button", { name: /^Fleet/ }));
    return user;
  }

  it("goes to the title on Enter, and back to the row on close", async () => {
    const user = await openList();
    screen.getByRole("button", { name: /^Van 2/ }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("heading", { name: "Van 2" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Close Van 2" }));
    expect(screen.getByRole("button", { name: /^Van 2/ })).toHaveFocus();
  });

  it("just closes when the row was clicked", async () => {
    const user = await openList();
    await user.click(screen.getByRole("button", { name: /^Van 2/ }));
    await user.click(screen.getByRole("button", { name: "Close Van 2" }));
    expect(screen.queryByRole("button", { name: /^Van 2/ })).not.toBeInTheDocument();
  });
});
