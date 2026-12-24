import { beforeEach, describe, expect, it, vi } from "vitest";
import client from "@/utils/client";
import { loadScenarioActions } from "./scenarioActions";

vi.mock("@/utils/client", () => ({
  default: {
    getScenarios: vi.fn(),
    loadScenarioByName: vi.fn(),
    startScenario: vi.fn(),
  },
}));

const file = (fileName: string, over = {}) => ({
  fileName,
  fileSize: 1,
  modifiedAt: "2026-01-05T08:00:00Z",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(client.loadScenarioByName).mockResolvedValue({ data: {} } as never);
  vi.mocked(client.startScenario).mockResolvedValue({ data: {} } as never);
});

describe("loadScenarioActions", () => {
  it("offers each usable scenario by name, and runs it", async () => {
    vi.mocked(client.getScenarios).mockResolvedValue({
      data: [file("rush.json", { name: "Rush hour" }), file("broken.json", { error: "not JSON" })],
    });
    const onRun = vi.fn();
    const actions = await loadScenarioActions(onRun);
    expect(actions.map((a) => a.label)).toEqual(["Run scenario: Rush hour"]);

    actions[0].run();
    await vi.waitFor(() => expect(client.startScenario).toHaveBeenCalledOnce());
    expect(client.loadScenarioByName).toHaveBeenCalledWith("rush.json");
    // The result shows on the Scenarios tab, so that is what opens.
    expect(onRun).toHaveBeenCalledOnce();
  });

  it("does not start what would not load", async () => {
    vi.mocked(client.getScenarios).mockResolvedValue({ data: [file("rush.json")] });
    vi.mocked(client.loadScenarioByName).mockResolvedValue({ error: "gone" });
    const [action] = await loadScenarioActions(vi.fn());
    expect(action.label).toBe("Run scenario: rush.json");
    action.run();
    await vi.waitFor(() => expect(client.loadScenarioByName).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(client.startScenario).not.toHaveBeenCalled();
  });

  it("offers nothing while the simulator is unreachable", async () => {
    vi.mocked(client.getScenarios).mockResolvedValue({ error: "down" });
    expect(await loadScenarioActions(vi.fn())).toEqual([]);
  });
});
