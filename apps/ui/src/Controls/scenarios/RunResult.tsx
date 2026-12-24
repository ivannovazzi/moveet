import { cn } from "@/lib/utils";
import { Eyebrow, Tag, mono } from "@/Dock/DockPanelKit";
import { ASSERTION_STATE, VERDICT, explainVerdict, humanize } from "@/lib/scenarioRuns";
import { formatClock } from "@/utils/duration";
import type { ScenarioAssertionResult, ScenarioRunResult } from "@/types";

function AssertionRow({ assertion }: { assertion: ScenarioAssertionResult }) {
  const { label, tone } = ASSERTION_STATE[assertion.state];
  return (
    <li className="grid grid-cols-[1fr_auto] items-start gap-2.5 border-t border-border-soft py-2 first:border-t-0">
      <div className="min-w-0">
        <div className="text-label font-medium text-foreground">{assertion.label}</div>
        <dl
          className={cn(
            mono,
            "mt-1 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 break-words text-meta text-muted-foreground"
          )}
        >
          <dt className="text-muted-foreground first-letter:uppercase">expected</dt>
          <dd className="min-w-0">{assertion.expected}</dd>
          <dt className="text-muted-foreground first-letter:uppercase">
            {assertion.state === "pending" ? "so far" : "actual"}
          </dt>
          <dd className={cn("min-w-0", assertion.state === "failed" && "text-status-error")}>
            {assertion.actual}
          </dd>
        </dl>
        {assertion.detail && assertion.state !== "passed" && (
          <p className="mt-1 break-words text-meta text-muted-foreground">{assertion.detail}</p>
        )}
      </div>
      <Tag tone={tone}>{label}</Tag>
    </li>
  );
}

/** How a run was graded: the verdict, each assertion, and events that failed. */
export default function RunResult({ run }: { run: ScenarioRunResult }) {
  const verdict = VERDICT[run.verdict];
  return (
    <section className="flex flex-col gap-1.5" aria-label="Run result">
      <div className="flex items-center justify-between gap-2">
        <Eyebrow>Result</Eyebrow>
        <div role="status">
          <Tag tone={verdict.tone}>{verdict.label}</Tag>
        </div>
      </div>
      <p className="text-meta text-muted-foreground">{explainVerdict(run)}</p>
      {run.assertions.length > 0 && (
        <ul className="flex flex-col" aria-label="Assertions">
          {run.assertions.map((assertion, i) => (
            <AssertionRow key={`${assertion.type}-${i}`} assertion={assertion} />
          ))}
        </ul>
      )}
      {run.routing.lastError && (
        <p className="break-words text-meta text-status-error">
          Last route search error: {run.routing.lastError}
        </p>
      )}
      {run.eventErrors.length > 0 && (
        <>
          <Eyebrow className="mt-1 text-status-error">Events that failed</Eyebrow>
          <ul className="flex flex-col gap-1" aria-label="Events that failed">
            {run.eventErrors.map((e, i) => (
              <li key={`${e.at}-${i}`} className="flex gap-2 text-meta">
                <span className={cn(mono, "text-muted-foreground")}>{formatClock(e.at)}</span>
                <span className="min-w-0 break-words text-muted-foreground">
                  <span className="text-foreground">{humanize(e.action)}</span> {e.error}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
