import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ScenariosPanel from "./ScenariosPanel";
import { discardDraft, getDraftState, openDraft } from "./scenarios/editor/draftStore";
import { resetStartForm } from "./scenarios/startOptions";
import { run as finishedRun } from "@/test/scenarioRuns";
import type {
  RepeatableRunStatus,
  ScenarioFile,
  ScenarioRunResult,
  ScenarioStartChoices,
  ScenarioStatus,
} from "@/types";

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
const mockGetStartChoices = vi.fn();
const mockStartRepeatableRun = vi.fn();
const mockCancelRepeatableRun = vi.fn();
const mockOnRepeatableRun = vi.fn();
const mockGetScenarioRun = vi.fn();
const mockOnConnectionStateChange = vi.fn();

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
    getStartChoices: (...args: unknown[]) => mockGetStartChoices(...args),
    getRepeatableRun: async () => ({ data: { state: "idle", progress: 0 } }),
    startRepeatableRun: (...args: unknown[]) => mockStartRepeatableRun(...args),
    cancelRepeatableRun: (...args: unknown[]) => mockCancelRepeatableRun(...args),
    onRepeatableRun: (...args: unknown[]) => mockOnRepeatableRun(...args),
    getScenarioRun: (...args: unknown[]) => mockGetScenarioRun(...args),
    onConnectionStateChange: (...args: unknown[]) => mockOnConnectionStateChange(...args),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  discardDraft();
  resetStartForm();
  mockOnScenarioEvent.mockReturnValue(mockOffScenarioEvent);
  mockOnRepeatableRun.mockReturnValue(() => {});
  mockOnConnectionStateChange.mockReturnValue(() => {});
  // Like a simulator without start options; the tests for them say otherwise.
  mockGetStartChoices.mockResolvedValue({ error: "HTTP 404", status: 404 });
  mockStartRepeatableRun.mockResolvedValue({ data: { state: "running", progress: 0 } });
  mockCancelRepeatableRun.mockResolvedValue({ data: { state: "cancelled", progress: 0 } });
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
    expect(good).toHaveTextContent("rush-hour.json1 min 30 s7 events1 assertion");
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
      expect(screen.getByText("Add vehicles")).toBeInTheDocument();
      expect(screen.getByText("Send direction")).toBeInTheDocument();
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
      expect(screen.getByTestId("event-log")).toHaveTextContent("2:00Run completed");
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
      "0:07Run paused0:06Dispatch gone0:05Create job"
    );
  });

  it("tells a simulator that does not answer from an empty library, and recovers", async () => {
    mockGetScenarios.mockResolvedValue({ data: undefined, error: "Failed to fetch" });
    render(<ScenariosPanel />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the scenarios: the simulator does not answer.");
    expect(screen.queryByText(/No scenarios found/)).not.toBeInTheDocument();
    await userEvent.setup().click(within(alert).getByRole("button", { name: "Retry" }));
    expect(mockGetScenarios).toHaveBeenCalledTimes(2);

    mockGetScenarios.mockResolvedValue({ data: mockScenarios });
    act(() => {
      for (const [state] of mockOnConnectionStateChange.mock.calls) {
        state({ state: "reconnecting" });
        state({ state: "connected" });
      }
    });
    expect(await screen.findByText("rush-hour.json")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("names coming events in words", async () => {
    mockGetScenarioStatus.mockResolvedValue({
      data: { ...runningStatus, upcomingEvents: [{ at: 45, type: "set_options" }] },
    });
    render(<ScenariosPanel />);
    expect(await screen.findByText("Set options")).toBeInTheDocument();
    expect(screen.queryByText("set_options")).not.toBeInTheDocument();
  });

  describe("start options", () => {
    const choices: ScenarioStartChoices = {
      strategies: ["nearest", "best_eta", "insertion"],
      defaultStrategy: "nearest",
      vehicles: 20,
      fleetSource: "simulator",
      maxVehicles: 100,
    };
    const loaded = (patch = {}) => ({
      data: { ...loadedStatus, scenario: { ...loadedStatus.scenario!, ...patch } },
    });
    const emitRepeatable = (status: RepeatableRunStatus) =>
      act(() => mockOnRepeatableRun.mock.calls[0][0](status));

    beforeEach(() => {
      mockGetScenarioStatus.mockResolvedValue(loaded());
      mockGetStartChoices.mockResolvedValue({ data: choices });
    });

    it("starts a live run with a strategy, a fleet size and a tempo", async () => {
      const user = userEvent.setup();
      render(<ScenariosPanel />);
      const strategy = await screen.findByLabelText("Dispatch jobs by");
      expect(within(strategy).queryByRole("option", { name: "External dispatcher" })).toBeNull();
      expect(screen.getByText(/two live runs never match exactly/)).toBeInTheDocument();
      await user.selectOptions(strategy, "Insertion");
      await user.type(screen.getByLabelText("Vehicles at start"), "12");
      expect(screen.getByText(/Starts over with a new fleet/)).toBeInTheDocument();
      await user.selectOptions(screen.getByLabelText("Tempo"), "60");
      await user.click(screen.getByRole("button", { name: "Start scenario" }));
      expect(mockStartScenario).toHaveBeenCalledWith({
        strategy: "insertion",
        vehicles: 12,
        speedMultiplier: 60,
      });
    });

    it("leaves everything as it is unless told otherwise", async () => {
      render(<ScenariosPanel />);
      await screen.findByLabelText("Dispatch jobs by");
      expect(screen.getByPlaceholderText("Keep the 20 there are")).toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole("button", { name: "Start scenario" }));
      expect(mockStartScenario).toHaveBeenCalledWith({});
    });

    it("offers the external dispatcher when the simulator has one", async () => {
      mockGetStartChoices.mockResolvedValue({
        data: { ...choices, strategies: [...choices.strategies, "external"] },
      });
      const user = userEvent.setup();
      render(<ScenariosPanel />);
      await user.selectOptions(await screen.findByLabelText("Dispatch jobs by"), "external");
      await user.click(screen.getByRole("radio", { name: "Repeatable" }));
      expect(screen.getByText(/only if your dispatcher gives the same answers/)).toBeVisible();
    });

    it("does not size a fleet that comes from the adapter, and says why", async () => {
      mockGetStartChoices.mockResolvedValue({ data: { ...choices, fleetSource: "adapter" } });
      render(<ScenariosPanel />);
      expect(await screen.findByLabelText("Vehicles at start")).toBeDisabled();
      expect(screen.getByText(/The fleet comes from the adapter/)).toBeInTheDocument();
    });

    it("holds back a number the simulator would refuse", async () => {
      const user = userEvent.setup();
      render(<ScenariosPanel />);
      await user.type(await screen.findByLabelText("Vehicles at start"), "101");
      expect(screen.getByText("Use a whole number from 0 to 100")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Start scenario" })).toBeDisabled();
    });

    it("runs from a seed, shows how far it is and then the result", async () => {
      const user = userEvent.setup();
      mockGetScenarioStatus.mockResolvedValue(loaded({ ownFleet: true }));
      render(<ScenariosPanel />);
      await user.click(await screen.findByRole("radio", { name: "Repeatable" }));
      expect(screen.queryByLabelText("Tempo")).not.toBeInTheDocument();
      await user.type(screen.getByLabelText("Seed"), "7");
      await user.click(screen.getByRole("button", { name: "Start repeatable run" }));
      // This scenario brings its own vehicles, so none are added to them.
      expect(screen.getByText("The scenario adds its own vehicles to these.")).toBeInTheDocument();
      expect(mockStartRepeatableRun).toHaveBeenCalledWith({ vehicles: 0, seed: 7 });

      const scenario = "Test Scenario";
      emitRepeatable({ state: "running", scenario, seed: 7, progress: 0.4 });
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
      await user.click(screen.getByRole("button", { name: "Cancel run" }));
      expect(mockCancelRepeatableRun).toHaveBeenCalled();

      mockGetScenarioRun.mockResolvedValue({ data: finishedRun("r1", { seed: 7 }) });
      emitRepeatable({ state: "completed", scenario, seed: 7, progress: 1, runId: "r1" });
      const result = await screen.findByRole("region", { name: "Run result" });
      expect(within(result).getByRole("status")).toHaveTextContent("Passed");
    });

    it("says why a repeatable run could not finish", async () => {
      render(<ScenariosPanel />);
      await userEvent.setup().click(await screen.findByRole("radio", { name: "Repeatable" }));
      emitRepeatable({
        state: "failed",
        scenario: "Test Scenario",
        seed: 1,
        progress: 0,
        error: "out of memory",
      });
      expect(await screen.findByRole("alert")).toHaveTextContent("out of memory");
    });
  });

  it("subscribes and unsubscribes to scenario events", () => {
    const { unmount } = render(<ScenariosPanel />);

    expect(mockOnScenarioEvent).toHaveBeenCalledOnce();

    unmount();

    expect(mockOffScenarioEvent).toHaveBeenCalledOnce();
  });
});
