import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import client from "@/utils/client";
import { describeSetup, humanize, loadFailure } from "@/lib/scenarioRuns";
import { useReconnect } from "@/hooks/useReconnect";
import { useRepeatableRun } from "@/hooks/useRepeatableRun";
import { useScenarioRun } from "@/hooks/useScenarioRun";
import type { ScenarioDocument, ScenarioFile, ScenarioStartChoices } from "@/types";
import {
  CreateButton,
  PanelBadge,
  PanelBody,
  PanelEmptyState,
  PanelErrorState,
  PanelHeader,
  PanelLoadingState,
  PanelProgress,
  PanelSectionLabel,
  PanelToolbar,
} from "./PanelPrimitives";
import RunResult from "./scenarios/RunResult";
import StartForm from "./scenarios/StartForm";
import { liveOptions, repeatableOptions, useStartForm } from "./scenarios/startOptions";
import { Button } from "@/components/ui/button";
import { Play, Pause, Stop, ScenarioIcon } from "@/components/Icons";
import { count } from "@/lib/plural";
import { formatClock, formatExactDuration } from "@/utils/duration";
import { LList, ROW_ACTION, Tag, mono } from "@/Dock/DockPanelKit";
import { toast } from "@/lib/toast";
import ScenarioEditor from "./scenarios/editor/ScenarioEditor";
import type { PickControl } from "./scenarios/editor/SchemaForm";
import {
  discardDraft,
  hideDraft,
  isDirty,
  openDraft,
  showDraft,
  useDraft,
  type Draft,
} from "./scenarios/editor/draftStore";

function formatFileSize(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const eventLabel = (n: number) => count(n, "event");

function assertionLabel(n = 0): string {
  return n === 0 ? "no assertions" : count(n, "assertion");
}

const controlIconClass = "size-3.5";

export interface ScenariosPanelProps {
  /** Lets the editor take coordinates from the map. */
  pick?: PickControl;
  vehicles?: { id: string; name: string }[];
}

export default function ScenariosPanel({ pick, vehicles }: ScenariosPanelProps) {
  const { status, log, ended, start, pause, resume, stop, load, run } = useScenarioRun();
  const repeatable = useRepeatableRun();
  const form = useStartForm();
  const { draft, open: editing, selected } = useDraft();
  /** `null` until the simulator answered once. */
  const [files, setFiles] = useState<ScenarioFile[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  /** `null` with a simulator that does not say; it then only knows a plain start. */
  const [choices, setChoices] = useState<ScenarioStartChoices | null>(null);

  const fetchScenarios = useCallback(() => {
    client.getScenarios().then((res) => {
      setListError(res.data ? null : loadFailure("scenarios", res));
      if (res.data) setFiles(res.data);
    });
  }, []);
  const fetchChoices = useCallback(() => {
    client.getStartChoices().then((res) => {
      if (res.data) setChoices(res.data);
    });
  }, []);

  useEffect(() => fetchScenarios(), [fetchScenarios]);
  // A run can leave vehicles behind, and the form says how many there are.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ended` counts the runs
  useEffect(() => fetchChoices(), [fetchChoices, ended, status.scenario?.name]);
  useReconnect(() => {
    fetchScenarios();
    fetchChoices();
  });

  const loadScenario = async (fileName: string) => {
    setLoading(fileName);
    await load(fileName);
    setLoading(null);
  };

  // One draft at a time: opening another must not drop unsaved work.
  const edit = async (fileName: string | null) => {
    if (isDirty(draft)) {
      toast.info(`Save or discard the draft of "${draft!.doc.name}" first`);
      return;
    }
    if (fileName === null) {
      openDraft();
      return;
    }
    const res = await client.getScenarioFile(fileName);
    if (!res.data) toast.error(res.error ?? `Could not read ${fileName}`);
    else if (!isEditable(res.data)) toast.error(`${fileName} is not laid out like a scenario`);
    else openDraft(res.data, fileName);
  };

  const runDraft = async (doc: ScenarioDocument) => {
    if (await run(doc)) hideDraft();
  };

  const scenarios = files ?? [];
  const hasScenario = status.scenario !== null;
  const isRunning = status.state === "running";
  const isPaused = status.state === "paused";
  const isActive = isRunning || isPaused;
  const duration = status.scenario?.duration ?? 0;
  const progress = duration > 0 ? Math.min((status.elapsed / duration) * 100, 100) : 0;

  const isRepeating = repeatable.status.state === "running";
  const repeats = !isActive && choices !== null && form.mode === "repeatable";
  const suggestedVehicles = status.scenario?.ownFleet ? 0 : (choices?.vehicles ?? 0);
  // The last repeatable run may have been of another scenario.
  const ownRepeat = repeatable.status.scenario === status.scenario?.name;
  const startRun = () =>
    repeats
      ? repeatable.start(repeatableOptions(form, suggestedVehicles))
      : start(liveOptions(form));

  if (draft && editing) {
    return (
      <PanelBody className="gap-4">
        <ScenarioEditor
          draft={draft}
          selected={selected}
          pick={pick}
          vehicles={vehicles}
          busy={isActive}
          onSaved={fetchScenarios}
          onRun={runDraft}
        />
      </PanelBody>
    );
  }

  return (
    <>
      <PanelHeader
        title="Scenarios"
        subtitle={
          scenarios.length === 0
            ? "Orchestrate scripted simulation events."
            : `${scenarios.length} scenario${scenarios.length === 1 ? "" : "s"} available`
        }
        badge={<PanelBadge>{scenarios.length}</PanelBadge>}
      />

      <PanelBody className="gap-4">
        <PanelToolbar
          summary={scenarios.length === 0 ? "No scenarios" : count(scenarios.length, "scenario")}
        >
          <CreateButton onClick={() => void edit(null)}>New scenario</CreateButton>
        </PanelToolbar>
        {draft && <DraftStrip draft={draft} />}

        {/* ── Loaded scenario info + controls ── */}
        {hasScenario && (
          <>
            <div className="flex flex-col gap-2 rounded-md bg-foreground/[0.04] p-3">
              <div className="text-label font-semibold text-foreground">
                {status.scenario!.name}
              </div>
              {status.scenario!.description && (
                <p className="text-meta text-muted-foreground">{status.scenario!.description}</p>
              )}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-meta tabular-nums text-muted-foreground">
                <span>{eventLabel(status.scenario!.eventCount)}</span>
                <span>{assertionLabel(status.scenario!.assertionCount)}</span>
                <span>{formatExactDuration(status.scenario!.duration)}</span>
                <span
                  className={cn(
                    "font-medium first-letter:uppercase",
                    isRunning && "text-status-ok",
                    isPaused && "text-status-warn",
                    status.state === "idle" && "text-muted-foreground"
                  )}
                >
                  {status.state}
                </span>
              </div>
            </div>

            {!isActive && choices && !(repeats && isRepeating) && (
              <StartForm
                choices={choices}
                suggestedVehicles={suggestedVehicles}
                ownFleet={status.scenario?.ownFleet ?? false}
                onStart={startRun}
              />
            )}
            {repeats && isRepeating && (
              <div className="flex flex-col gap-2">
                <PanelProgress
                  label="Repeatable run progress"
                  percent={repeatable.status.progress * 100}
                  left={`${repeatable.status.scenario}, seed ${repeatable.status.seed}`}
                  right={`${Math.round(repeatable.status.progress * 100)}%`}
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={() => void repeatable.cancel()}
                >
                  Cancel run
                </Button>
              </div>
            )}

            <div className="flex gap-2 py-1 empty:hidden">
              {status.state === "idle" && !choices && (
                <Button
                  size="sm"
                  variant="default"
                  onClick={() => void start()}
                  aria-label="Start scenario"
                >
                  <Play className={controlIconClass} />
                  Start
                </Button>
              )}
              {isRunning && (
                <Button variant="outline" size="sm" onClick={pause} aria-label="Pause scenario">
                  <Pause className={controlIconClass} />
                  Pause
                </Button>
              )}
              {isPaused && (
                <Button size="sm" variant="default" onClick={resume} aria-label="Resume scenario">
                  <Play className={controlIconClass} />
                  Resume
                </Button>
              )}
              {isActive && (
                <Button
                  variant="outline"
                  size="sm"
                  className="text-status-error hover:text-status-error"
                  onClick={stop}
                  aria-label="Stop scenario"
                >
                  <Stop className={controlIconClass} />
                  Stop
                </Button>
              )}
            </div>

            {status.simulationRunning === false && !repeats && (
              <p
                className="rounded-md bg-status-warn/10 px-3 py-2 text-meta text-foreground"
                role="status"
              >
                The simulation is stopped, so the scenario waits until you start it.
              </p>
            )}

            {/* ── Progress bar ── */}
            {isActive && (
              <PanelProgress
                label="Scenario progress"
                percent={progress}
                left={`${formatClock(status.elapsed)} / ${formatClock(duration)}`}
                right={`${status.eventsExecuted} / ${status.scenario!.eventCount} events`}
              />
            )}

            {/* ── Pass or fail, of the kind of run the form is set to ── */}
            {!repeats && status.run && <RunResult run={status.run} />}
            {repeats && ownRepeat && repeatable.record && (
              <>
                <RunResult run={{ runId: repeatable.record.id, ...repeatable.record }} />
                <p className="text-meta text-muted-foreground">
                  {describeSetup(repeatable.record).join(", ")}. Kept under Runs, to compare with
                  another.
                </p>
              </>
            )}
            {repeats && ownRepeat && repeatable.status.state === "failed" && (
              <PanelErrorState>The run could not finish: {repeatable.status.error}</PanelErrorState>
            )}

            {/* ── Upcoming events ── */}
            {isActive && status.upcomingEvents.length > 0 && (
              <>
                <PanelSectionLabel>Upcoming</PanelSectionLabel>
                <div className="flex flex-col gap-1">
                  {status.upcomingEvents.slice(0, 5).map((ev, i) => (
                    <div
                      key={i}
                      className="flex items-center gap-3 px-0 py-0.5 text-meta text-muted-foreground"
                    >
                      <span className="min-w-10 tabular-nums text-muted-foreground">
                        {formatClock(ev.at)}
                      </span>
                      <span className="text-foreground">{humanize(ev.type)}</span>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* ── Event log ── */}
            {!repeats && log.length > 0 && (
              <>
                <PanelSectionLabel>Event log</PanelSectionLabel>
                <div
                  className="flex max-h-[200px] flex-col gap-1 overflow-y-auto"
                  data-testid="event-log"
                >
                  {log.map((entry) => (
                    <div key={entry.id} className="flex items-baseline gap-3 px-0 py-0.5 text-meta">
                      <span className="min-w-10 tabular-nums text-muted-foreground">
                        {entry.time === undefined ? "" : formatClock(entry.time)}
                      </span>
                      <span className="min-w-0 break-words text-muted-foreground">
                        {humanize(entry.label)}
                        {entry.error && <span className="text-status-error"> {entry.error}</span>}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {/* ── Available scenarios list ── */}
        {hasScenario && scenarios.length > 0 && <PanelSectionLabel>Available</PanelSectionLabel>}
        {listError && <PanelErrorState onRetry={fetchScenarios}>{listError}</PanelErrorState>}
        {files === null && !listError && <PanelLoadingState>Reading scenarios…</PanelLoadingState>}
        {files?.length === 0 && !listError && (
          <PanelEmptyState icon={<ScenarioIcon />} title="No scenarios found">
            Make one with New scenario, or save a recording as one.
          </PanelEmptyState>
        )}
        {scenarios.length > 0 && (
          <LList className={cn(!hasScenario && !draft && !listError ? "-mt-4" : "-mt-2")}>
            {scenarios.map((file) => {
              const isLoading = loading === file.fileName;
              return (
                <div
                  key={file.fileName}
                  className="flex items-center border-t border-border-soft pr-2.5 first:border-t-0"
                >
                  <button
                    type="button"
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-2.5 px-4 py-2 text-left disabled:cursor-default disabled:opacity-60",
                      ROW_ACTION,
                      isLoading && "bg-selected"
                    )}
                    onClick={() => loadScenario(file.fileName)}
                    disabled={isLoading || isActive || file.error !== undefined}
                    aria-label={`Load scenario ${file.fileName}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div
                        className="truncate text-label font-medium text-foreground"
                        title={file.fileName}
                      >
                        {file.name ?? file.fileName.replace(/\.json$/, "")}
                      </div>
                      {file.description && (
                        <div className="mt-0.5 line-clamp-2 text-meta text-muted-foreground">
                          {file.description}
                        </div>
                      )}
                      {file.warnings?.map(({ message }) => (
                        <div key={message} className="mt-0.5 text-meta text-status-warn">
                          {message}
                        </div>
                      ))}
                      {file.error && (
                        <div className="mt-0.5 line-clamp-2 break-words text-meta text-status-error">
                          {file.error}
                        </div>
                      )}
                      <div
                        className={cn(
                          mono,
                          "mt-0.5 flex flex-wrap gap-x-2 text-meta text-muted-foreground"
                        )}
                        title={`${formatFileSize(file.fileSize)}, saved ${formatDate(file.modifiedAt)}`}
                      >
                        <span className="truncate">{file.fileName}</span>
                        {file.duration !== undefined && (
                          <span>{formatExactDuration(file.duration)}</span>
                        )}
                        {file.eventCount !== undefined && (
                          <span>{eventLabel(file.eventCount)}</span>
                        )}
                        {file.assertionCount !== undefined && (
                          <span>{assertionLabel(file.assertionCount)}</span>
                        )}
                      </div>
                    </div>
                    {isLoading && <Tag tone="accent">Loading</Tag>}
                    {file.error && <Tag tone="error">Invalid</Tag>}
                  </button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Edit scenario ${file.fileName}`}
                    onClick={() => void edit(file.fileName)}
                  >
                    Edit
                  </Button>
                </div>
              );
            })}
          </LList>
        )}
      </PanelBody>
    </>
  );
}

/** Whether the editor can show it. What it holds may still be invalid; that is for the editor. */
function isEditable(doc: ScenarioDocument): boolean {
  const typed = (value: unknown) =>
    typeof (value as { type?: unknown } | null | undefined)?.type === "string";
  return (
    Array.isArray(doc.events) &&
    doc.events.every((event) => typed(event?.action)) &&
    (doc.assertions === undefined || (Array.isArray(doc.assertions) && doc.assertions.every(typed)))
  );
}

/** The way back to a draft that was put aside. */
function DraftStrip({ draft }: { draft: Draft }) {
  const [confirming, setConfirming] = useState(false);
  const dirty = isDirty(draft);
  return (
    <section
      aria-label="Scenario draft"
      className="flex items-center justify-between gap-2 rounded-md border border-border-soft bg-foreground/[0.03] px-3 py-2"
    >
      <div className="min-w-0">
        <div className="truncate text-label font-medium text-foreground">{draft.doc.name}</div>
        <div className="text-meta text-muted-foreground">
          {dirty ? "Draft with unsaved changes" : "Open in the editor"}
        </div>
      </div>
      <div className="flex shrink-0 gap-1.5">
        <Button
          size="sm"
          variant={confirming ? "destructive" : "ghost"}
          onClick={() => (dirty && !confirming ? setConfirming(true) : discardDraft())}
          onBlur={() => setConfirming(false)}
        >
          {confirming ? "Discard changes" : dirty ? "Discard" : "Close"}
        </Button>
        <Button variant="outline" size="sm" onClick={showDraft}>
          Edit draft
        </Button>
      </div>
    </section>
  );
}
