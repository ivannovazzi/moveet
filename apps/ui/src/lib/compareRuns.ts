import type { ScenarioAssertionResult, ScenarioRunRecord } from "@/types";

export interface MetricRow {
  label: string;
  a: string;
  b: string;
  /** Signed difference from A to B, `null` when equal, "n/a" when only one was measured. */
  delta: string | null;
  /** Absent when the change is neither, or too small to say. */
  verdict?: "better" | "worse";
}

export type AssertionChange = "same" | "changed" | "fixed" | "broke" | "added" | "removed";

export interface AssertionRow {
  key: string;
  label: string;
  a: ScenarioAssertionResult | null;
  b: ScenarioAssertionResult | null;
  change: AssertionChange;
}

interface Metric {
  label: string;
  unit?: string;
  better?: "more" | "less";
  read: (run: ScenarioRunRecord) => number | null;
}

/** Nearest-rank, like the simulator's own ETA assertion. */
function p95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

/**
 * What a run is compared for first: its jobs, then what they cost, then the
 * circumstances. Only a metric that is clearly good or bad has a `better`:
 * more distance, say, can mean a detour or one more job done.
 */
const METRICS: Metric[] = [
  { label: "Jobs completed", better: "more", read: (r) => r.metrics.jobs.complete },
  { label: "Jobs failed", better: "less", read: (r) => r.metrics.jobs.failed },
  { label: "Jobs unfinished", better: "less", read: (r) => r.metrics.jobs.unfinished },
  { label: "Jobs late", better: "less", read: (r) => r.metrics.jobs.late ?? null },
  { label: "Jobs past SLA", better: "less", read: (r) => r.metrics.jobs.slaBreached },
  { label: "Jobs created", read: (r) => r.metrics.jobs.total },
  {
    label: "Wait for pickup, p95",
    unit: "s",
    better: "less",
    read: (r) => p95(r.metrics.jobs.pickupWaitSeconds ?? []),
  },
  {
    label: "Pickup ETA, p95",
    unit: "s",
    better: "less",
    read: (r) => p95(r.metrics.jobs.etaToPickupSeconds),
  },
  {
    label: "Dropoff ETA, p95",
    unit: "s",
    better: "less",
    read: (r) => p95(r.metrics.jobs.etaToDropoffSeconds),
  },
  {
    label: "Driven empty",
    unit: "km",
    better: "less",
    read: (r) => r.metrics.fleetUse?.emptyKm ?? null,
  },
  { label: "Distance", unit: "km", read: (r) => r.metrics.vehicles.totalDistanceKm },
  { label: "Events failed", better: "less", read: (r) => r.eventErrors.length },
  { label: "Route searches failed", better: "less", read: (r) => r.routing.failed },
  { label: "Vehicles", read: (r) => r.metrics.vehicles.count },
  { label: "Average speed", unit: "km/h", read: (r) => r.metrics.vehicles.avgSpeedKph },
  {
    label: "Longest idle",
    unit: "s",
    read: (r) => {
      const idle = Object.values(r.metrics.vehicles.maxIdleSecondsById);
      return idle.length === 0 ? null : idle.reduce((max, s) => Math.max(max, s), 0);
    },
  },
  { label: "Events run", read: (r) => r.eventsExecuted },
  { label: "Scenario time", unit: "s", read: (r) => r.elapsedSeconds },
];

/** Share of the first value under which a measured (not counted) change says nothing. */
const NOISE = 0.01;

function judge({ unit, better }: Metric, from: number, delta: number): MetricRow["verdict"] {
  if (!better || delta === 0) return undefined;
  if (unit && Math.abs(delta) < Math.abs(from) * NOISE) return undefined;
  return delta > 0 === (better === "more") ? "better" : "worse";
}

/** Tenths for seconds, which carry timer jitter; hundredths for the rest. */
function round(value: number, unit?: string): number {
  const factor = unit === "s" ? 10 : 100;
  return Math.round(value * factor) / factor;
}

function format(value: number | null, unit?: string): string {
  if (value === null) return "none";
  return unit ? `${round(value, unit)} ${unit}` : String(round(value));
}

/** One run's metrics, in the order the comparison uses. */
export function describeMetrics(run: ScenarioRunRecord): Array<{ label: string; value: string }> {
  return METRICS.map(({ label, unit, read }) => ({ label, value: format(read(run), unit) }));
}

export function compareMetrics(a: ScenarioRunRecord, b: ScenarioRunRecord): MetricRow[] {
  return METRICS.map((metric) => {
    const { label, unit, read } = metric;
    const [from, to] = [read(a), read(b)];
    const row = { label, a: format(from, unit), b: format(to, unit) };
    if (from === null || to === null) return { ...row, delta: from === to ? null : "n/a" };
    const delta = round(round(to, unit) - round(from, unit), unit);
    return {
      ...row,
      delta: delta === 0 ? null : `${delta > 0 ? "+" : ""}${delta}`,
      verdict: judge(metric, from, delta),
    };
  });
}

function changeOf(
  a: ScenarioAssertionResult | null,
  b: ScenarioAssertionResult | null
): AssertionChange {
  if (!a) return "added";
  if (!b) return "removed";
  if (a.state === "passed" && b.state === "failed") return "broke";
  if (a.state === "failed" && b.state === "passed") return "fixed";
  return a.state === b.state && a.actual === b.actual ? "same" : "changed";
}

/**
 * Pairs assertions by type and label (which spells out the threshold), so an
 * edited assertion shows as one removed and one added rather than as a result
 * that changed. Repeats are paired in order.
 */
export function compareAssertions(a: ScenarioRunRecord, b: ScenarioRunRecord): AssertionRow[] {
  const keyed = (run: ScenarioRunRecord) => {
    const seen = new Map<string, number>();
    return new Map(
      run.assertions.map((assertion) => {
        const base = `${assertion.type}|${assertion.label}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        return [`${base}|${n}`, assertion] as const;
      })
    );
  };
  const [left, right] = [keyed(a), keyed(b)];
  return [...new Set([...left.keys(), ...right.keys()])].map((key) => {
    const [from, to] = [left.get(key) ?? null, right.get(key) ?? null];
    return { key, label: (from ?? to)!.label, a: from, b: to, change: changeOf(from, to) };
  });
}

/** What differs between the setups of two runs, and so could explain any other difference. */
export function differentSetups(a: ScenarioRunRecord, b: ScenarioRunRecord): string[] {
  const parts: Array<[string, unknown, unknown]> = [
    ["scenario", a.scenario.name, b.scenario.name],
    ["map", a.map, b.map],
    ["seed", a.seed, b.seed],
    ["outcome", a.outcome, b.outcome],
  ];
  // An older run does not say how it was started.
  if (a.setup && b.setup) {
    parts.push(
      ["kind of run", a.setup.mode, b.setup.mode],
      ["dispatch strategy", a.setup.strategy, b.setup.strategy],
      ["vehicles at start", a.setup.vehicles, b.setup.vehicles]
    );
  }
  return parts.filter(([, x, y]) => x !== y).map(([name]) => name);
}
