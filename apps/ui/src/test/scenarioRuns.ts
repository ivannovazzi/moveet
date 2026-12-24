import type { ScenarioRunRecord, ScenarioRunSummary } from "@/types";

/** A finished run for tests. */
export function run(id: string, patch: Partial<ScenarioRunRecord> = {}): ScenarioRunRecord {
  return {
    id,
    scenario: { name: "Night", duration: 60, eventCount: 2, assertionCount: 1 },
    seed: null,
    map: "demo",
    startedAt: "2026-05-01T10:00:00.000Z",
    endedAt: "2026-05-01T10:01:00.000Z",
    outcome: "completed",
    verdict: "passed",
    assertionsPassed: 1,
    eventErrorCount: 0,
    eventsExecuted: 2,
    elapsedSeconds: 60,
    metrics: {
      simSeconds: 60,
      jobs: {
        total: 2,
        complete: 2,
        failed: 0,
        cancelled: 0,
        unfinished: 0,
        slaBreached: 0,
        etaToPickupSeconds: [10, 20],
        etaToDropoffSeconds: [],
        errors: [],
      },
      vehicles: {
        count: 2,
        avgSpeedKph: 20,
        totalDistanceKm: 1.5,
        maxIdleSecondsById: { a: 3, b: 9 },
      },
    },
    assertions: [
      {
        type: "job_failures",
        label: "failed jobs <= 0",
        state: "passed",
        expected: "<= 0 failed",
        actual: "0 failed",
      },
    ],
    eventErrors: [],
    routing: { failed: 0 },
    ...patch,
  };
}

/** What the list endpoint returns for it. */
export function summary(record: ScenarioRunRecord): ScenarioRunSummary {
  const { metrics, assertions, eventErrors, routing, eventsExecuted, elapsedSeconds, ...rest } =
    record;
  return rest;
}
