import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { requestRun } from "@/hooks/runFocus";
import RunsPanel from "./RunsPanel";
import { summary, run } from "@/test/scenarioRuns";
import type { ScenarioEventPayload } from "@/types";

const getScenarioRuns = vi.fn();
const getScenarioRun = vi.fn();
const deleteScenarioRun = vi.fn();
const offScenarioEvent = vi.fn();
const onScenarioEvent = vi.fn();
const onRepeatableRun = vi.fn();
const onConnectionStateChange = vi.fn();
vi.mock("@/utils/client", () => ({
  default: {
    getScenarioRuns: (...a: unknown[]) => getScenarioRuns(...a),
    getScenarioRun: (...a: unknown[]) => getScenarioRun(...a),
    deleteScenarioRun: (...a: unknown[]) => deleteScenarioRun(...a),
    onScenarioEvent: (...a: unknown[]) => onScenarioEvent(...a),
    onRepeatableRun: (...a: unknown[]) => onRepeatableRun(...a),
    onConnectionStateChange: (...a: unknown[]) => onConnectionStateChange(...a),
  },
}));

const older = run("old", { startedAt: "2026-05-01T10:00:00.000Z" });
const newer = run("new", {
  startedAt: "2026-05-02T10:00:00.000Z",
  verdict: "failed",
  assertionsPassed: 0,
  assertions: [{ ...older.assertions[0], state: "failed", actual: "3 failed" }],
});
const ungraded = run("ungraded", {
  startedAt: "2026-04-01T10:00:00.000Z",
  verdict: "not_graded",
  assertionsPassed: 0,
  assertions: [],
});

beforeEach(() => {
  vi.clearAllMocks();
  onScenarioEvent.mockReturnValue(offScenarioEvent);
  onRepeatableRun.mockReturnValue(() => {});
  onConnectionStateChange.mockReturnValue(() => {});
  const all = [newer, older, ungraded];
  getScenarioRuns.mockResolvedValue({
    data: { persistent: true, total: 3, runs: all.map(summary) },
  });
  getScenarioRun.mockImplementation(async (id: string) => ({ data: all.find((r) => r.id === id) }));
  deleteScenarioRun.mockResolvedValue({ data: undefined });
});

describe("RunsPanel", () => {
  it("lists runs with their verdict", async () => {
    render(<RunsPanel />);
    const rows = await screen.findAllByRole("button", { name: /^Open run/ });
    expect(rows.map((r) => within(r).getByText(/Passed|Failed|Not graded/).textContent)).toEqual([
      "Failed",
      "Passed",
      "Not graded",
    ]);
    expect(screen.queryByText(/Kept in memory/)).not.toBeInTheDocument();
  });

  it("says when runs will not outlive a restart", async () => {
    getScenarioRuns.mockResolvedValue({ data: { persistent: false, total: 0, runs: [] } });
    render(<RunsPanel />);
    expect(await screen.findByText(/Kept in memory/)).toBeInTheDocument();
    expect(screen.getByText(/No runs yet/)).toBeInTheDocument();
  });

  it("shows why the history cannot be read", async () => {
    getScenarioRuns.mockResolvedValue({ error: "offline" });
    render(<RunsPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
  });

  it("compares two runs, the older one first whatever the order they were ticked in", async () => {
    const user = userEvent.setup();
    render(<RunsPanel />);
    const boxes = await screen.findAllByRole("checkbox");
    const compare = screen.getByRole("button", { name: "Compare" });
    expect(compare).toBeDisabled();
    await user.click(boxes[0]);
    await user.click(boxes[1]);
    expect(boxes[2]).toBeDisabled();
    await user.click(compare);

    expect(await screen.findByRole("region", { name: "Run A" })).toHaveTextContent("Passed");
    expect(screen.getByRole("region", { name: "Run B" })).toHaveTextContent("Failed");
    const assertion = within(screen.getByRole("list", { name: "Assertions compared" })).getByRole(
      "listitem"
    );
    expect(assertion).toHaveTextContent("Broke");
    expect(assertion).toHaveTextContent("3 failed");

    // Every metric is equal here, so the filter leaves only the assertion.
    expect(screen.getByRole("table")).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Only differences" }));
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(assertion).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All runs" }));
    expect(await screen.findAllByRole("button", { name: /^Open run/ })).toHaveLength(3);
  });

  it("opens one run, and deletes it only after a second click", async () => {
    const user = userEvent.setup();
    render(<RunsPanel />);
    await user.click((await screen.findAllByRole("button", { name: /^Open run/ }))[0]);
    expect(await screen.findByRole("region", { name: "Run result" })).toHaveTextContent("Failed");
    expect(screen.getByRole("button", { name: "All runs" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Delete run" }));
    expect(deleteScenarioRun).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Delete for good" }));
    expect(deleteScenarioRun).toHaveBeenCalledWith("new");
    await waitFor(() => expect(getScenarioRuns).toHaveBeenCalledTimes(2));
  });

  it("offers another try, and tries by itself when the simulator is back", async () => {
    getScenarioRuns.mockResolvedValue({ error: "Failed to fetch" });
    render(<RunsPanel />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load the runs: the simulator does not answer.");
    await userEvent.setup().click(within(alert).getByRole("button", { name: "Try again" }));
    expect(getScenarioRuns).toHaveBeenCalledTimes(2);

    getScenarioRuns.mockResolvedValue({
      data: { persistent: true, total: 1, runs: [summary(older)] },
    });
    const state = onConnectionStateChange.mock.calls[0][0];
    act(() => {
      state({ state: "reconnecting" });
      state({ state: "connected" });
    });
    expect(await screen.findByRole("button", { name: /^Open run/ })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows how each run was started, in the list and side by side", async () => {
    const user = userEvent.setup();
    const setup = { mode: "repeatable", strategy: "nearest", forced: false, vehicles: 0 } as const;
    const a = run("a", { seed: 7, setup });
    const b = run("b", {
      startedAt: "2026-05-03T10:00:00.000Z",
      seed: 7,
      setup: { ...setup, strategy: "insertion", forced: true },
    });
    getScenarioRuns.mockResolvedValue({
      data: { persistent: true, total: 2, runs: [b, a].map(summary) },
    });
    getScenarioRun.mockImplementation(async (id: string) => ({ data: id === "a" ? a : b }));
    render(<RunsPanel />);
    const rows = await screen.findAllByRole("button", { name: /^Open run/ });
    expect(rows[0]).toHaveTextContent("Repeatable, seed 7, Insertion, 0 vehicles at start");
    expect(rows[1]).toHaveTextContent("Nearest by default");

    for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Compare" }));
    expect(await screen.findByRole("note")).toHaveTextContent("differ in dispatch strategy");
    expect(screen.getByRole("region", { name: "Run B" })).toHaveTextContent("Insertion");
  });

  it("says better or worse in words, and that two live runs always differ a little", async () => {
    const user = userEvent.setup();
    const setup = { mode: "live", strategy: "nearest", forced: false, vehicles: 9 } as const;
    const a = run("a", { setup });
    const { jobs } = a.metrics;
    const b = run("b", {
      startedAt: "2026-05-03T10:00:00.000Z",
      setup,
      metrics: { ...a.metrics, simSeconds: 60, jobs: { ...jobs, complete: 1, failed: 1 } },
      elapsedSeconds: 61,
    });
    getScenarioRuns.mockResolvedValue({
      data: { persistent: true, total: 2, runs: [b, a].map(summary) },
    });
    getScenarioRun.mockImplementation(async (id: string) => ({ data: id === "a" ? a : b }));
    render(<RunsPanel />);
    for (const box of await screen.findAllByRole("checkbox")) await user.click(box);
    await user.click(screen.getByRole("button", { name: "Compare" }));
    const row = (name: string) => screen.getByRole("rowheader", { name }).closest("tr");
    await screen.findByRole("table");
    expect(row("Jobs completed")).toHaveTextContent("-1 worse");
    expect(row("Scenario time")).toHaveTextContent("+1");
    expect(row("Scenario time")).not.toHaveTextContent(/better|worse/);
    expect(screen.getByRole("note")).toHaveTextContent("Repeatable");
  });

  it("refreshes when a repeatable run ends", async () => {
    render(<RunsPanel />);
    await screen.findAllByRole("checkbox");
    const handler = onRepeatableRun.mock.calls[0][0];
    act(() => handler({ state: "running", progress: 0.2 }));
    expect(getScenarioRuns).toHaveBeenCalledTimes(1);
    act(() => handler({ state: "completed", progress: 1 }));
    await waitFor(() => expect(getScenarioRuns).toHaveBeenCalledTimes(2));
  });

  it("opens the run a notice asked for", async () => {
    render(<RunsPanel />);
    await screen.findAllByRole("checkbox");
    act(() => requestRun("new"));
    expect(await screen.findByRole("region", { name: "Run result" })).toHaveTextContent("Failed");
  });

  it("refreshes when a run ends", async () => {
    render(<RunsPanel />);
    await screen.findAllByRole("checkbox");
    const handler = onScenarioEvent.mock.calls[0][0] as (d: ScenarioEventPayload) => void;
    act(() => handler({ type: "scenario:event" }));
    expect(getScenarioRuns).toHaveBeenCalledTimes(1);
    act(() => handler({ type: "scenario:completed" }));
    await waitFor(() => expect(getScenarioRuns).toHaveBeenCalledTimes(2));
  });
});
