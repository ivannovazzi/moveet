import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import {
  compareAssertions,
  compareMetrics,
  describeMetrics,
  differentSetups,
  type AssertionChange,
  type MetricRow,
} from "@/lib/compareRuns";
import { ASSERTION_STATE, VERDICT, describeSetup, loadFailure } from "@/lib/scenarioRuns";
import { useRequestedRun } from "@/hooks/runFocus";
import { useReconnect } from "@/hooks/useReconnect";
import { Button } from "@/components/Inputs";
import { ScenarioIcon } from "@/components/Icons";
import { Eyebrow, LList, Tag, mono, toneFillClass, type StatusTone } from "@/Dock/DockPanelKit";
import {
  PanelBody,
  PanelEmptyState,
  PanelErrorState,
  PanelHeader,
  PanelLoadingState,
} from "@/Controls/PanelPrimitives";
import type { ScenarioRunList, ScenarioRunRecord, ScenarioRunSummary } from "@/types";
import RunResult from "./RunResult";

type View =
  | { kind: "list" }
  | { kind: "run"; run: ScenarioRunRecord }
  | { kind: "compare"; a: ScenarioRunRecord; b: ScenarioRunRecord };

function formatStart(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

const setupLine = (run: ScenarioRunSummary) => describeSetup(run).join(", ");
const whenLine = (run: ScenarioRunSummary) =>
  `${formatStart(run.startedAt)}, ${run.map ?? "unknown map"}`;

/**
 * Finished scenario runs. One opens in full; two are compared side by side.
 * The older of the two is always on the left, so a difference reads as what
 * changed since.
 */
export default function RunsPanel() {
  const [list, setList] = useState<ScenarioRunList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState<View>({ kind: "list" });

  const refresh = useCallback(() => {
    client.getScenarioRuns().then((res) => {
      setError(res.data ? null : loadFailure("runs", res));
      if (res.data) setList(res.data);
    });
  }, []);

  useEffect(() => {
    refresh();
    const offs = [
      client.onScenarioEvent((data) => {
        if (data.type === "scenario:completed" || data.type === "scenario:stopped") refresh();
      }),
      client.onRepeatableRun(({ state }) => {
        if (state === "completed") refresh();
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [refresh]);
  useReconnect(refresh);

  const open = async (ids: string[]) => {
    const results = await Promise.all(ids.map((id) => client.getScenarioRun(id)));
    const failed = results.find((res) => !res.data);
    if (failed) {
      toast.error(failed.error ?? "Could not read the run");
      refresh();
      return;
    }
    const runs = results.map((res) => res.data as ScenarioRunRecord);
    runs.sort((x, y) => x.startedAt.localeCompare(y.startedAt));
    setView(
      runs.length === 2
        ? { kind: "compare", a: runs[0], b: runs[1] }
        : { kind: "run", run: runs[0] }
    );
  };

  useRequestedRun((id) => void open([id]));

  const remove = async (id: string) => {
    const res = await client.deleteScenarioRun(id);
    // 404: already gone, which is what was asked for.
    if (res.error && res.status !== 404) {
      toast.error(res.error);
      return;
    }
    setSelected((prev) => prev.filter((x) => x !== id));
    setView({ kind: "list" });
    refresh();
  };

  const back = () => setView({ kind: "list" });

  return (
    <>
      <PanelHeader title="Runs" subtitle="Finished scenario runs and how they were graded." />
      <PanelBody className="gap-3">
        {view.kind === "run" && <RunDetail run={view.run} onBack={back} onDelete={remove} />}
        {view.kind === "compare" && <RunComparison a={view.a} b={view.b} onBack={back} />}
        {view.kind === "list" && (
          <>
            {error && <PanelErrorState onRetry={refresh}>{error}</PanelErrorState>}
            {!list && !error && <PanelLoadingState>Reading runs…</PanelLoadingState>}
            {list && (
              <RunList
                list={list}
                selected={selected}
                onSelect={setSelected}
                onOpen={(ids) => void open(ids)}
              />
            )}
          </>
        )}
      </PanelBody>
    </>
  );
}

function RunList({
  list,
  selected,
  onSelect,
  onOpen,
}: {
  list: ScenarioRunList;
  selected: string[];
  onSelect: (ids: string[]) => void;
  onOpen: (ids: string[]) => void;
}) {
  return (
    <>
      {!list.persistent && (
        <p className="text-meta text-muted-foreground">
          Kept in memory: the last 50 runs, until the simulator restarts. Set
          <code className={cn(mono, "mx-1 text-foreground")}>PERSISTENCE_ENABLED=true</code>
          to keep them.
        </p>
      )}
      {list.runs.length === 0 ? (
        <PanelEmptyState icon={<ScenarioIcon />}>
          No runs yet. Start a scenario and its result is kept here.
        </PanelEmptyState>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta text-muted-foreground" role="status">
              {selected.length === 0 ? "Tick two runs to compare them" : `${selected.length} of 2`}
            </span>
            <Button
              variant="default"
              size="sm"
              isDisabled={selected.length !== 2}
              onClick={() => onOpen(selected)}
            >
              Compare
            </Button>
          </div>
          <LList className="px-0 pt-0">
            {list.runs.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                checked={selected.includes(run.id)}
                canCheck={selected.length < 2}
                onCheck={(on) =>
                  onSelect(on ? [...selected, run.id] : selected.filter((id) => id !== run.id))
                }
                onOpen={() => onOpen([run.id])}
              />
            ))}
          </LList>
          {list.total > list.runs.length && (
            <p className="text-meta text-muted-foreground">
              Showing the newest {list.runs.length} of {list.total} runs.
            </p>
          )}
        </>
      )}
    </>
  );
}

function RunRow({
  run,
  checked,
  canCheck,
  onCheck,
  onOpen,
}: {
  run: ScenarioRunSummary;
  checked: boolean;
  canCheck: boolean;
  onCheck: (checked: boolean) => void;
  onOpen: () => void;
}) {
  const verdict = VERDICT[run.verdict];
  const name = `${run.scenario.name}, ${formatStart(run.startedAt)}`;
  const graded = run.scenario.assertionCount ?? 0;
  return (
    <div className="flex items-center gap-2.5 border-t border-border-soft first:border-t-0">
      {/* The label is the target: the box alone is too small to hit. */}
      <label className="-mx-1 grid size-6 shrink-0 cursor-pointer place-items-center has-disabled:cursor-not-allowed">
        <input
          type="checkbox"
          checked={checked}
          disabled={!checked && !canCheck}
          onChange={(e) => onCheck(e.target.checked)}
          aria-label={`Compare ${name}`}
          className="size-3.5 scheme-dark accent-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        />
      </label>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Open run ${name}: ${verdict.label}`}
        className="grid min-w-0 flex-1 grid-cols-[1fr_auto] items-center gap-2.5 rounded-[2px] py-[9px] pr-1 text-left transition-colors duration-fast ease-standard hover:bg-foreground/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0">
          <span className="block truncate text-label font-medium text-foreground">
            {run.scenario.name}
          </span>
          <span className="mt-0.5 block text-micro text-muted-foreground">{setupLine(run)}</span>
          <span className={cn(mono, "mt-0.5 block truncate text-micro text-muted-foreground")}>
            {whenLine(run)}
          </span>
        </span>
        <span className="flex items-center gap-2">
          {run.verdict !== "not_graded" && (
            <span className={cn(mono, "text-micro text-muted-foreground")}>
              {run.assertionsPassed}/{graded}
            </span>
          )}
          <Tag tone={verdict.tone}>{verdict.label}</Tag>
        </span>
      </button>
    </div>
  );
}

/** Back button of a sub-view. Takes focus, since the control that led here is gone. */
function BackRow({ onBack, children }: { onBack: () => void; children?: React.ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="flex items-center justify-between gap-2">
      <Button ref={ref} size="sm" onClick={onBack}>
        All runs
      </Button>
      {children}
    </div>
  );
}

function RunDetail({
  run,
  onBack,
  onDelete,
}: {
  run: ScenarioRunRecord;
  onBack: () => void;
  onDelete: (id: string) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <BackRow onBack={onBack}>
        <Button
          size="sm"
          variant={confirming ? "destructive" : "outline"}
          onClick={() => (confirming ? void onDelete(run.id) : setConfirming(true))}
          onBlur={() => setConfirming(false)}
        >
          {confirming ? "Delete for good" : "Delete run"}
        </Button>
      </BackRow>
      <div>
        <h3 className="text-sm font-semibold text-foreground">{run.scenario.name}</h3>
        <p className="mt-0.5 text-micro text-muted-foreground">{setupLine(run)}</p>
        <p className={cn(mono, "mt-0.5 text-micro text-muted-foreground")}>{whenLine(run)}</p>
      </div>
      <RunResult
        run={{
          runId: run.id,
          outcome: run.outcome,
          verdict: run.verdict,
          assertions: run.assertions,
          eventErrors: run.eventErrors,
          routing: run.routing,
        }}
      />
      <Eyebrow>Metrics</Eyebrow>
      <dl className="grid grid-cols-[1fr_auto] text-meta">
        {describeMetrics(run).map(({ label, value }) => (
          <div
            key={label}
            className="col-span-2 grid grid-cols-subgrid border-t border-border-soft py-1 first:border-t-0"
          >
            <dt className="text-muted-foreground">{label}</dt>
            <dd className={cn(mono, "text-right text-foreground")}>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

const CHANGE: Record<AssertionChange, { label: string; tone: StatusTone }> = {
  same: { label: "Same", tone: "idle" },
  changed: { label: "Changed", tone: "warn" },
  fixed: { label: "Fixed", tone: "ok" },
  broke: { label: "Broke", tone: "error" },
  added: { label: "Only in B", tone: "accent" },
  removed: { label: "Only in A", tone: "accent" },
};

const cell = "border-t border-border-soft py-1.5 pl-3 align-top first:pl-0";
const head = "pb-1.5 pl-3 text-left align-bottom font-medium text-muted-foreground first:pl-0";

function RunComparison({
  a,
  b,
  onBack,
}: {
  a: ScenarioRunRecord;
  b: ScenarioRunRecord;
  onBack: () => void;
}) {
  const [onlyDifferences, setOnlyDifferences] = useState(false);
  const setups = differentSetups(a, b);
  const assertions = compareAssertions(a, b).filter((r) => !onlyDifferences || r.change !== "same");
  const metrics = compareMetrics(a, b).filter((r) => !onlyDifferences || r.delta !== null);

  return (
    <>
      <BackRow onBack={onBack}>
        <label className="flex min-h-6 cursor-pointer items-center gap-2 text-meta text-muted-foreground">
          <input
            type="checkbox"
            checked={onlyDifferences}
            onChange={(e) => setOnlyDifferences(e.target.checked)}
            className="size-3.5 scheme-dark accent-accent"
          />
          Only differences
        </label>
      </BackRow>

      <div className="grid grid-cols-2 gap-2">
        <RunCard letter="A" run={a} />
        <RunCard letter="B" run={b} />
      </div>
      {setups.length > 0 && (
        <p
          className="rounded-md border border-status-warn/30 bg-status-warn/10 px-2.5 py-1.5 text-meta text-foreground"
          role="note"
        >
          These runs differ in {setups.join(", ")}, which can explain the differences below.
        </p>
      )}
      {setups.length === 0 && a.setup?.mode === "live" && (
        <p className="text-meta text-muted-foreground" role="note">
          Two live runs differ a little even when started alike, because real time paces them.
          Repeatable runs with one seed do not.
        </p>
      )}

      <Eyebrow>Assertions</Eyebrow>
      {assertions.length === 0 ? (
        <p className="text-meta text-muted-foreground">
          {onlyDifferences ? "No differences." : "Neither run has assertions."}
        </p>
      ) : (
        <ul className="flex flex-col" aria-label="Assertions compared">
          {assertions.map((row) => (
            <li key={row.key} className="border-t border-border-soft py-2 first:border-t-0">
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 text-label font-medium text-foreground">{row.label}</span>
                <Tag tone={CHANGE[row.change].tone}>{CHANGE[row.change].label}</Tag>
              </div>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {([row.a, row.b] as const).map((result, i) => (
                  <div
                    key={i === 0 ? "a" : "b"}
                    className={cn(mono, "min-w-0 text-meta text-muted-foreground")}
                  >
                    <span className="sr-only">{i === 0 ? "Run A: " : "Run B: "}</span>
                    {result ? (
                      <>
                        <span className={cn(result.state === "failed" && "text-status-error")}>
                          {ASSERTION_STATE[result.state].label}
                        </span>
                        <span className="block break-words">{result.actual}</span>
                      </>
                    ) : (
                      "not asserted"
                    )}
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Eyebrow>Metrics</Eyebrow>
      {metrics.length === 0 ? (
        <p className="text-meta text-muted-foreground">No differences.</p>
      ) : (
        <table className="w-full border-collapse text-meta">
          <thead>
            <tr>
              <th scope="col" className={head}>
                Metric
              </th>
              <th scope="col" className={cn(head, "text-right")}>
                A
              </th>
              <th scope="col" className={cn(head, "text-right")}>
                B
              </th>
              <th scope="col" className={cn(head, "text-right")}>
                Change
              </th>
            </tr>
          </thead>
          <tbody>
            {metrics.map((row) => (
              <tr key={row.label}>
                <th scope="row" className={cn(cell, "text-left font-normal text-muted-foreground")}>
                  {row.label}
                </th>
                {[row.a, row.b].map((value, i) => (
                  <td
                    key={i === 0 ? "a" : "b"}
                    className={cn(
                      cell,
                      mono,
                      "whitespace-nowrap text-right",
                      row.delta === null ? "text-muted-foreground" : "text-foreground"
                    )}
                  >
                    {value}
                  </td>
                ))}
                <td
                  className={cn(
                    cell,
                    mono,
                    "whitespace-nowrap text-right",
                    row.verdict ? CHANGE_TEXT[row.verdict] : "text-muted-foreground"
                  )}
                >
                  <MetricChange row={row} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

const CHANGE_TEXT = { better: "text-status-ok", worse: "text-status-error" };

/** The difference, and whether that is good. The arrow points where the value went. */
function MetricChange({ row: { delta, verdict } }: { row: MetricRow }) {
  if (delta === null) return "same";
  if (!verdict) return delta;
  const Arrow = delta.startsWith("-") ? ArrowDown : ArrowUp;
  return (
    <span className="inline-flex items-center gap-1">
      <Arrow className="size-3" aria-hidden />
      {delta} <span className="font-sans">{verdict}</span>
    </span>
  );
}

function RunCard({ letter, run }: { letter: "A" | "B"; run: ScenarioRunRecord }) {
  const verdict = VERDICT[run.verdict];
  return (
    <section
      aria-label={`Run ${letter}`}
      className="flex min-w-0 flex-col gap-1 rounded-md border border-border-soft bg-foreground/[0.03] p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <Eyebrow>Run {letter}</Eyebrow>
        <span className={cn("size-1.5 rounded-full", toneFillClass(verdict.tone))} aria-hidden />
      </div>
      <div className="truncate text-label font-medium text-foreground" title={run.scenario.name}>
        {run.scenario.name}
      </div>
      <div className="text-meta text-muted-foreground">
        {verdict.label}
        {run.verdict !== "not_graded" && `, ${run.assertionsPassed}/${run.assertions.length} held`}
      </div>
      <div className="flex flex-col text-micro text-muted-foreground">
        {describeSetup(run).map((part) => (
          <span key={part} className="text-foreground">
            {part}
          </span>
        ))}
        <span className={cn(mono, "mt-0.5")}>{formatStart(run.startedAt)}</span>
        <span className={cn(mono, "truncate")}>{run.map ?? "unknown map"}</span>
      </div>
    </section>
  );
}
