import path from "path";
import { describe, expect, it, vi } from "vitest";
import type { RepeatableRunStatus, ScenarioRunRecord } from "@moveet/shared-types";
import type { ScenarioRunReport } from "../headless/ScenarioRunner";
import {
  RepeatableRuns,
  type RepeatableRunner,
  type RunHandle,
} from "../modules/scenario/RepeatableRuns";
import { scenarioSchema } from "../modules/scenario/types";

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");
const PICKUP = { lat: 45.5, lng: -73.57 };
const DROPOFF = { lat: 45.504, lng: -73.564 };

const scenario = scenarioSchema.parse({
  name: "repeat",
  duration: 120,
  events: [
    {
      at: 1,
      action: { type: "create_job", pickup: PICKUP, dropoff: DROPOFF, strategy: "nearest" },
    },
  ],
  assertions: [{ type: "job_failures", atMost: 0 }],
});
const map = () => ({ id: "test", geojsonPath: FIXTURE_PATH });

/** Resolves with the state a run settles in. */
function settled(runs: RepeatableRuns): Promise<RepeatableRunStatus> {
  return new Promise((resolve) => {
    runs.on("status", (status: RepeatableRunStatus) => {
      if (status.state !== "running") resolve(status);
    });
  });
}

/** What a run came to, without what says which run it was. */
function outcomeOf({ id, startedAt, endedAt, ...rest }: ScenarioRunRecord) {
  return rest;
}

describe("RepeatableRuns", () => {
  it("gives the same result for the same seed, in a process of its own", async () => {
    const runs = new RepeatableRuns({ map });
    const records: ScenarioRunRecord[] = [];
    runs.on("run", (record) => records.push(record));

    for (const seed of [7, 7, 8]) {
      const end = settled(runs);
      runs.start(scenario, { seed, vehicles: 3, strategy: "best_eta" });
      expect(await end).toMatchObject({ state: "completed", progress: 1, seed });
    }

    const [first, again, other] = records.map(outcomeOf);
    expect(again).toEqual(first);
    expect(other.metrics).not.toEqual(first.metrics);
    expect(first).toMatchObject({
      map: "test",
      seed: 7,
      verdict: "passed",
      setup: { mode: "repeatable", strategy: "best_eta", forced: true, vehicles: 3 },
    });
  }, 60_000);

  it("says why a scenario cannot run on the map", async () => {
    const runs = new RepeatableRuns({ map });
    const away = scenarioSchema.parse({
      ...scenario,
      events: [
        { at: 1, action: { type: "create_job", pickup: { lat: 1, lng: 1 }, dropoff: DROPOFF } },
      ],
    });
    const end = settled(runs);
    runs.start(away);
    const status = await end;
    expect(status.state).toBe("failed");
    expect(status.error).toMatch(/outside the map.*Switch to the map/);
  }, 60_000);

  describe("with a runner that never ends", () => {
    function pending() {
      const handles: Array<RunHandle & { finish: (report: ScenarioRunReport) => void }> = [];
      const runner: RepeatableRunner = () => {
        let finish!: (report: ScenarioRunReport) => void;
        const result = new Promise<ScenarioRunReport>((resolve) => {
          finish = resolve;
        });
        const handle = { result, cancel: vi.fn(), finish };
        handles.push(handle);
        return handle;
      };
      return { runs: new RepeatableRuns({ map, runner }), handles };
    }

    it("runs one at a time", () => {
      const { runs } = pending();
      expect(runs.start(scenario)).toMatchObject({ state: "running", seed: 1, scenario: "repeat" });
      expect(() => runs.start(scenario)).toThrow("already in progress");
    });

    it("cancels, and ignores what the cancelled run still says", async () => {
      const { runs, handles } = pending();
      const onRun = vi.fn();
      runs.on("run", onRun);
      expect(runs.cancel()).toBe(false);
      runs.start(scenario);
      expect(runs.cancel()).toBe(true);
      expect(handles[0].cancel).toHaveBeenCalled();
      handles[0].finish({} as ScenarioRunReport);
      await Promise.resolve();
      expect(runs.status().state).toBe("cancelled");
      expect(onRun).not.toHaveBeenCalled();
      expect(runs.start(scenario).state).toBe("running");
    });
  });
});
