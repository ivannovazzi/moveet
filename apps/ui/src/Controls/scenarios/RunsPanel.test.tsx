import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RunsPanel from "./RunsPanel";
import { summary, run } from "@/test/scenarioRuns";
import type { ScenarioEventPayload } from "@/types";

const getScenarioRuns = vi.fn();
const getScenarioRun = vi.fn();
const deleteScenarioRun = vi.fn();
const onScenarioEvent = vi.fn();
const offScenarioEvent = vi.fn();
vi.mock("@/utils/client", () => ({
  default: {
    getScenarioRuns: (...a: unknown[]) => getScenarioRuns(...a),
    getScenarioRun: (...a: unknown[]) => getScenarioRun(...a),
    deleteScenarioRun: (...a: unknown[]) => deleteScenarioRun(...a),
    onScenarioEvent: (...a: unknown[]) => onScenarioEvent(...a),
    offScenarioEvent: (...a: unknown[]) => offScenarioEvent(...a),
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
