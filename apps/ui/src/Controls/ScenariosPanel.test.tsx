import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ScenariosPanel from "./ScenariosPanel";
import { discardDraft, getDraftState, openDraft } from "./scenarios/editor/draftStore";
import type { ScenarioFile, ScenarioRunResult, ScenarioStatus } from "@/types";

const idleStatus: ScenarioStatus = {
  state: "idle",
  scenario: null,
  elapsed: 0,
  eventIndex: 0,
  eventsExecuted: 0,
  upcomingEvents: [],
};

const loadedStatus: ScenarioStatus = {
  state: "idle",
  scenario: { name: "Test Scenario", duration: 120, eventCount: 5 },
  elapsed: 0,
  eventIndex: 0,
  eventsExecuted: 0,
  upcomingEvents: [],
};

const runningStatus: ScenarioStatus = {
  state: "running",
  scenario: { name: "Test Scenario", duration: 120, eventCount: 5 },
  elapsed: 30,
  eventIndex: 2,
  eventsExecuted: 2,
  upcomingEvents: [
    { at: 45, type: "addVehicles" },
    { at: 60, type: "sendDirection" },
  ],
};

const pausedStatus: ScenarioStatus = {
  ...runningStatus,
  state: "paused",
};

const mockScenarios: ScenarioFile[] = [
  {
    fileName: "rush-hour.json",
    fileSize: 2048,
    modifiedAt: "2026-03-01T10:00:00Z",
  },
  {
    fileName: "night-shift.json",
    fileSize: 1024,
    modifiedAt: "2026-03-02T12:00:00Z",
  },
];

const mockGetScenarios = vi.fn();
const mockGetScenarioStatus = vi.fn();
const mockLoadScenarioByName = vi.fn();
const mockLoadScenario = vi.fn();
const mockGetScenarioFile = vi.fn();
const mockStartScenario = vi.fn();
const mockPauseScenario = vi.fn();
const mockResumeScenario = vi.fn();
const mockStopScenario = vi.fn();
const mockOnScenarioEvent = vi.fn();
const mockOffScenarioEvent = vi.fn();

vi.mock("@/utils/client", () => ({
  default: {
    getScenarios: (...args: unknown[]) => mockGetScenarios(...args),
    getScenarioStatus: (...args: unknown[]) => mockGetScenarioStatus(...args),
    loadScenarioByName: (...args: unknown[]) => mockLoadScenarioByName(...args),
    loadScenario: (...args: unknown[]) => mockLoadScenario(...args),
    getScenarioFile: (...args: unknown[]) => mockGetScenarioFile(...args),
    getScenarioSchema: async () => ({
      data: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    }),
    validateScenario: async () => ({ data: { valid: true, issues: [], warnings: [] } }),
    startScenario: (...args: unknown[]) => mockStartScenario(...args),
    pauseScenario: (...args: unknown[]) => mockPauseScenario(...args),
    resumeScenario: (...args: unknown[]) => mockResumeScenario(...args),
    stopScenario: (...args: unknown[]) => mockStopScenario(...args),
    onScenarioEvent: (...args: unknown[]) => mockOnScenarioEvent(...args),
    offScenarioEvent: (...args: unknown[]) => mockOffScenarioEvent(...args),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  discardDraft();
  mockLoadScenario.mockResolvedValue({ data: { status: "loaded" } });
  mockGetScenarios.mockResolvedValue({ data: mockScenarios });
  mockGetScenarioStatus.mockResolvedValue({ data: idleStatus });
  mockLoadScenarioByName.mockResolvedValue({
    data: {
      status: "loaded",
      scenario: { name: "rush-hour", duration: 120, eventCount: 5 },
    },
  });
  mockStartScenario.mockResolvedValue({ data: runningStatus });
  mockPauseScenario.mockResolvedValue({ data: pausedStatus });
  mockStopScenario.mockResolvedValue({ data: idleStatus });
});

describe("ScenariosPanel", () => {
  it("renders header with title and badge", async () => {
    render(<ScenariosPanel />);

    expect(screen.getByRole("heading", { name: "Scenarios" })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("2")).toBeInTheDocument();
    });
  });

  it("opens a library file in the editor and returns to it later", async () => {
    const user = userEvent.setup();
    mockGetScenarioFile.mockResolvedValue({ data: { name: "Rush", duration: 60, events: [] } });
    render(<ScenariosPanel />);
    await user.click(await screen.findByRole("button", { name: "Edit scenario rush-hour.json" }));
    await user.type(await screen.findByLabelText("Name"), "!");
    await user.click(screen.getByRole("button", { name: "Back" }));

    const strip = within(await screen.findByRole("region", { name: "Scenario draft" }));
    expect(strip.getByText("Rush!")).toBeInTheDocument();
    // Another file does not push out unsaved work.
    await user.click(screen.getByRole("button", { name: "New scenario" }));
    expect(getDraftState()).toMatchObject({ open: false, draft: { doc: { name: "Rush!" } } });

    await user.click(strip.getByRole("button", { name: "Discard" }));
    expect(getDraftState().draft).not.toBeNull();
    await user.click(strip.getByRole("button", { name: "Discard changes" }));
    expect(getDraftState().draft).toBeNull();
  });

  it("refuses to edit a file that is not laid out like a scenario", async () => {
    mockGetScenarioFile.mockResolvedValue({ data: { name: "x" } });
    render(<ScenariosPanel />);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Edit scenario rush-hour.json" }));
    expect(mockGetScenarioFile).toHaveBeenCalledWith("rush-hour.json");
    expect(getDraftState().draft).toBeNull();
  });

  it("runs a draft and then shows the run, keeping the draft", async () => {
    openDraft({ name: "Rush", duration: 60, events: [] });
    render(<ScenariosPanel />);
    const runButton = await screen.findByRole("button", { name: "Run" });
    await waitFor(() => expect(runButton).toBeEnabled());
    await userEvent.setup().click(runButton);
    expect(mockLoadScenario).toHaveBeenCalledWith({ name: "Rush", duration: 60, events: [] });
    expect(await screen.findByRole("button", { name: "Stop scenario" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Scenario draft" })).toBeInTheDocument();
  });

  it("renders scenario list when idle", async () => {
    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByText("rush-hour")).toBeInTheDocument();
      expect(screen.getByText("night-shift")).toBeInTheDocument();
    });
  });

  it("describes each scenario and flags a file it cannot use", async () => {
    mockGetScenarios.mockResolvedValue({
      data: [
        {
          ...mockScenarios[0],
          name: "Rush hour",
          description: "Morning peak on the ring road",
          duration: 90,
          eventCount: 7,
          assertionCount: 1,
          warnings: [{ path: ["variables"], message: "variables have no effect" }],
        },
        { ...mockScenarios[1], error: "duration: Required" },
      ],
    });
    render(<ScenariosPanel />);

    const good = await screen.findByLabelText("Load scenario rush-hour.json");
    expect(good).toHaveTextContent("Rush hour");
    expect(good).toHaveTextContent("Morning peak on the ring road");
    expect(good).toHaveTextContent("variables have no effect");
    expect(good).toBeEnabled();
    expect(good).toHaveTextContent("rush-hour.json1m 30s7 events1 assertion");
    const bad = screen.getByLabelText("Load scenario night-shift.json");
    expect(bad).toBeDisabled();
    expect(bad).toHaveTextContent("duration: Required");
  });

  it("shows empty state when no scenarios", async () => {
    mockGetScenarios.mockResolvedValue({ data: [] });

    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByText("No scenarios found")).toBeInTheDocument();
    });
  });

  it("loads scenario on click", async () => {
    const user = userEvent.setup();
    mockLoadScenarioByName.mockResolvedValue({
      data: {
        status: "loaded",
        scenario: { name: "rush-hour", duration: 120, eventCount: 5 },
      },
    });
    // After loading, status should reflect the loaded scenario
    mockGetScenarioStatus
      .mockResolvedValueOnce({ data: idleStatus })
      .mockResolvedValue({ data: loadedStatus });

    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByLabelText("Load scenario rush-hour.json")).toBeInTheDocument();
    });

    await user.click(screen.getByLabelText("Load scenario rush-hour.json"));

    expect(mockLoadScenarioByName).toHaveBeenCalledWith("rush-hour.json");
  });

  it("shows controls when scenario loaded", async () => {
    mockGetScenarioStatus.mockResolvedValue({ data: loadedStatus });

    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByText("Test Scenario")).toBeInTheDocument();
      expect(screen.getByText("5 events")).toBeInTheDocument();
      expect(screen.getByLabelText("Start scenario")).toBeInTheDocument();
    });
  });

  it("shows pause/stop controls when running", async () => {
    mockGetScenarioStatus.mockResolvedValue({ data: runningStatus });

    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByLabelText("Pause scenario")).toBeInTheDocument();
      expect(screen.getByLabelText("Stop scenario")).toBeInTheDocument();
    });
  });

  it("shows resume/stop controls when paused", async () => {
    mockGetScenarioStatus.mockResolvedValue({ data: pausedStatus });

    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByLabelText("Resume scenario")).toBeInTheDocument();
      expect(screen.getByLabelText("Stop scenario")).toBeInTheDocument();
    });
  });

  it("shows progress bar when running", async () => {
    mockGetScenarioStatus.mockResolvedValue({ data: runningStatus });

    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByRole("progressbar")).toBeInTheDocument();
      expect(screen.getByText("2 / 5 events")).toBeInTheDocument();
    });
  });

  it("shows upcoming events when running", async () => {
    mockGetScenarioStatus.mockResolvedValue({ data: runningStatus });

    render(<ScenariosPanel />);

    await waitFor(() => {
      expect(screen.getByText("Upcoming")).toBeInTheDocument();
      expect(screen.getByText("addVehicles")).toBeInTheDocument();
      expect(screen.getByText("sendDirection")).toBeInTheDocument();
    });
  });

  it("resumes a paused scenario instead of starting it over", async () => {
    const user = userEvent.setup();
    mockGetScenarioStatus.mockResolvedValue({ data: pausedStatus });
    mockResumeScenario.mockResolvedValue({ data: runningStatus });
    render(<ScenariosPanel />);

    await user.click(await screen.findByLabelText("Resume scenario"));

    expect(mockResumeScenario).toHaveBeenCalledOnce();
    expect(mockStartScenario).not.toHaveBeenCalled();
    expect(await screen.findByLabelText("Pause scenario")).toBeInTheDocument();
  });

  it("warns when the simulation is not running", async () => {
    mockGetScenarioStatus.mockResolvedValue({
      data: { ...loadedStatus, simulationRunning: false },
    });
    render(<ScenariosPanel />);
    expect(
      await screen.findByText(/simulation is stopped, so the scenario waits/)
    ).toBeInTheDocument();
  });

  describe("run result", () => {
    const gradedRun: ScenarioRunResult = {
      runId: "r1",
      outcome: "completed",
      verdict: "failed",
      assertions: [
        {
          type: "job_failures",
          label: "at most 0 failed jobs",
          state: "passed",
          expected: "<= 0",
          actual: "0",
        },
        {
          type: "fleet_avg_speed",
          label: "fleet average speed >= 20 km/h",
          state: "failed",
          expected: ">= 20 km/h",
          actual: "12.5 km/h",
        },
      ],
      eventErrors: [{ at: 65, action: "dispatch", error: "Vehicle x not found" }],
      routing: { failed: 1, lastError: "worker crashed" },
    };
    const withRun = (run: ScenarioRunResult) => ({ data: { ...loadedStatus, run } });

    it("shows the verdict and every assertion with expected, actual and state", async () => {
      mockGetScenarioStatus.mockResolvedValue(withRun(gradedRun));
      render(<ScenariosPanel />);

      const result = await screen.findByRole("region", { name: "Run result" });
      expect(within(result).getByRole("status")).toHaveTextContent("Failed");
      const rows = within(within(result).getByRole("list", { name: "Assertions" })).getAllByRole(
        "listitem"
      );
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent("Pass");
      expect(rows[1]).toHaveTextContent("Fail");
      expect(rows[1]).toHaveTextContent("expected>= 20 km/h");
      expect(rows[1]).toHaveTextContent("actual12.5 km/h");
      expect(within(result).getByRole("list", { name: "Events that failed" })).toHaveTextContent(
        "1:05Dispatch Vehicle x not found"
      );
      expect(result).toHaveTextContent("Last route search error: worker crashed");
    });

    it("says not graded, never passed, when there are no assertions", async () => {
      mockGetScenarioStatus.mockResolvedValue(
        withRun({ ...gradedRun, verdict: "not_graded", assertions: [], eventErrors: [] })
      );
      render(<ScenariosPanel />);
      const result = await screen.findByRole("region", { name: "Run result" });
      expect(within(result).getByRole("status")).toHaveTextContent("Not graded");
      expect(result).not.toHaveTextContent(/pass/i);
    });

    it("fetches the grade as soon as the run completes", async () => {
      mockGetScenarioStatus.mockResolvedValue({ data: loadedStatus });
      render(<ScenariosPanel />);
      await screen.findByLabelText("Start scenario");
      mockGetScenarioStatus.mockResolvedValue(withRun(gradedRun));
      act(() => mockOnScenarioEvent.mock.calls[0][0]({ type: "scenario:completed", elapsed: 120 }));
      expect(await screen.findByRole("region", { name: "Run result" })).toBeInTheDocument();
      expect(screen.getByTestId("event-log")).toHaveTextContent("2m 0sRun completed");
    });
  });

  it("logs actions, failures and pauses with their time on the timeline", async () => {
    mockGetScenarioStatus.mockResolvedValue({ data: runningStatus });
    render(<ScenariosPanel />);
    await screen.findByLabelText("Pause scenario");
    act(() => {
      const emit = mockOnScenarioEvent.mock.calls[0][0];
      emit({ type: "scenario:event", at: 5, action: { type: "create_job" } });
      emit({ type: "scenario:event-error", at: 6, action: { type: "dispatch" }, error: "gone" });
      // The simulator reports a pause in milliseconds.
      emit({ type: "scenario:paused", elapsed: 7000 });
    });
    expect(screen.getByTestId("event-log")).toHaveTextContent(
      "7sRun paused6sDispatch gone5sCreate job"
    );
  });

  it("subscribes and unsubscribes to scenario events", () => {
    const { unmount } = render(<ScenariosPanel />);

    expect(mockOnScenarioEvent).toHaveBeenCalledOnce();

    unmount();

    expect(mockOffScenarioEvent).toHaveBeenCalledOnce();
  });
});
