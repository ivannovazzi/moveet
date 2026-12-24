import type { ScenarioRunRecord, ScenarioRunSummary } from "@moveet/shared-types";
import type { StateStore } from "../StateStore";

/** Where finished scenario runs are kept. */
export interface ScenarioRunStore {
  /** Whether runs outlive a restart of the simulator. */
  readonly persistent: boolean;
  save(record: ScenarioRunRecord): void;
  /** Newest first. */
  list(limit: number): ScenarioRunSummary[];
  count(): number;
  get(id: string): ScenarioRunRecord | undefined;
  /** False when there is no such run. */
  delete(id: string): boolean;
}

/** The part of a record a list shows. */
export function summarizeRun(record: ScenarioRunRecord): ScenarioRunSummary {
  const { eventsExecuted, elapsedSeconds, metrics, assertions, eventErrors, routing, ...summary } =
    record;
  return summary;
}

/** The most recent runs, in the simulator's SQLite database. */
export class SqliteScenarioRunStore implements ScenarioRunStore {
  readonly persistent = true;

  constructor(
    private readonly db: StateStore,
    private readonly capacity = 500
  ) {}

  save(record: ScenarioRunRecord): void {
    this.db.insertScenarioRun(
      {
        id: record.id,
        scenario: record.scenario.name,
        seed: record.seed,
        map: record.map,
        started_at: record.startedAt,
        verdict: record.verdict,
        summary: JSON.stringify(summarizeRun(record)),
        record: JSON.stringify(record),
      },
      this.capacity
    );
  }

  list(limit: number): ScenarioRunSummary[] {
    return this.db.listScenarioRuns(limit).map((json) => JSON.parse(json) as ScenarioRunSummary);
  }

  count(): number {
    return this.db.countScenarioRuns();
  }

  get(id: string): ScenarioRunRecord | undefined {
    const json = this.db.getScenarioRun(id);
    return json === undefined ? undefined : (JSON.parse(json) as ScenarioRunRecord);
  }

  delete(id: string): boolean {
    return this.db.deleteScenarioRun(id);
  }
}

/** The most recent runs of this process, for when persistence is off. */
export class MemoryScenarioRunStore implements ScenarioRunStore {
  readonly persistent = false;
  /** Insertion order is oldest first. */
  private readonly runs = new Map<string, ScenarioRunRecord>();

  constructor(private readonly capacity = 50) {}

  save(record: ScenarioRunRecord): void {
    this.runs.set(record.id, record);
    if (this.runs.size > this.capacity) {
      const oldest = this.runs.keys().next();
      if (!oldest.done) this.runs.delete(oldest.value);
    }
  }

  list(limit: number): ScenarioRunSummary[] {
    return [...this.runs.values()].reverse().slice(0, limit).map(summarizeRun);
  }

  count(): number {
    return this.runs.size;
  }

  get(id: string): ScenarioRunRecord | undefined {
    return this.runs.get(id);
  }

  delete(id: string): boolean {
    return this.runs.delete(id);
  }
}
