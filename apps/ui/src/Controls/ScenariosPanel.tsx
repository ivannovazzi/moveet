import { useCallback, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import client from "@/utils/client";
import { describeSetup, humanize, loadFailure } from "@/lib/scenarioRuns";
import { useReconnect } from "@/hooks/useReconnect";
import { useRepeatableRun } from "@/hooks/useRepeatableRun";
import { useScenarioRun } from "@/hooks/useScenarioRun";
import type { ScenarioDocument, ScenarioFile, ScenarioStartChoices } from "@/types";
import {
  PanelBadge,
  PanelBody,
  PanelEmptyState,
  PanelErrorState,
  PanelHeader,
  PanelLoadingState,
  PanelSectionLabel,
} from "./PanelPrimitives";
import RunResult from "./scenarios/RunResult";
import StartForm from "./scenarios/StartForm";
import { liveOptions, repeatableOptions, useStartForm } from "./scenarios/startOptions";
import { Button } from "@/components/Inputs";
import { Play, Pause, Stop, ScenarioIcon } from "@/components/Icons";
import { LList, Tag, mono } from "@/Dock/DockPanelKit";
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

function formatSeconds(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

const eventLabel = (count: number) => `${count} event${count === 1 ? "" : "s"}`;

function assertionLabel(count = 0): string {
  if (count === 0) return "no assertions";
  return `${count} assertion${count === 1 ? "" : "s"}`;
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
        {draft && <DraftStrip draft={draft} />}

        {/* ── Loaded scenario info + controls ── */}
        {hasScenario && (
          <>
            <div className="flex flex-col gap-2 rounded-md border border-accent/15 bg-accent/5 p-3">
              <div className="text-sm font-semibold text-foreground">{status.scenario!.name}</div>
              {status.scenario!.description && (
                <p className="text-meta text-muted-foreground">{status.scenario!.description}</p>
              )}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span>{eventLabel(status.scenario!.eventCount)}</span>
                <span>{assertionLabel(status.scenario!.assertionCount)}</span>
                <span>{formatSeconds(status.scenario!.duration)}</span>
                <span
                  className={cn(
                    "font-medium",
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
                <RunProgress
                  label="Repeatable run progress"
                  percent={repeatable.status.progress * 100}
                  left={`${repeatable.status.scenario}, seed ${repeatable.status.seed}`}
                  right={`${Math.round(repeatable.status.progress * 100)}%`}
                />
                <Button size="sm" className="self-start" onClick={() => void repeatable.cancel()}>
                  Cancel run
                </Button>
              </div>
            )}

            <div className="flex gap-2 py-1 empty:hidden">
              {status.state === "idle" && !choices && (
                <Button variant="default" onClick={() => void start()} aria-label="Start scenario">
                  <Play className={controlIconClass} />
                  Start
                </Button>
              )}
              {isRunning && (
                <Button onClick={pause} aria-label="Pause scenario">
                  <Pause className={controlIconClass} />
                  Pause
                </Button>
              )}
              {isPaused && (
                <Button variant="default" onClick={resume} aria-label="Resume scenario">
                  <Play className={controlIconClass} />
                  Resume
                </Button>
              )}
              {isActive && (
                <Button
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
                className="rounded-md border border-status-warn/30 bg-status-warn/10 px-2.5 py-1.5 text-meta text-foreground"
                role="status"
              >
                The simulation is stopped, so the scenario waits until you start it.
              </p>
            )}

            {/* ── Progress bar ── */}
            {isActive && (
              <RunProgress
                label="Scenario progress"
                percent={progress}
                left={`${formatSeconds(status.elapsed)} / ${formatSeconds(duration)}`}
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
                      className="flex items-center gap-3 rounded-sm px-2 py-1 text-xs text-muted-foreground"
                    >
                      <span className="min-w-10 font-mono tabular-nums text-muted-foreground">
                        {formatSeconds(ev.at)}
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
                <PanelSectionLabel>Event Log</PanelSectionLabel>
                <div
                  className="flex max-h-[200px] flex-col gap-1 overflow-y-auto"
                  data-testid="event-log"
                >
                  {log.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-baseline gap-3 rounded-sm bg-muted/30 px-2 py-1 text-xs"
                    >
                      <span className="min-w-10 font-mono tabular-nums text-muted-foreground">
                        {entry.time === undefined ? "" : formatSeconds(entry.time)}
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
        <div className="flex items-center justify-between gap-2">
          <PanelSectionLabel>Available</PanelSectionLabel>
          <Button size="sm" onClick={() => void edit(null)}>
            New scenario
          </Button>
        </div>
        {listError && <PanelErrorState onRetry={fetchScenarios}>{listError}</PanelErrorState>}
        {files === null && !listError && <PanelLoadingState>Reading scenarios…</PanelLoadingState>}
        {files?.length === 0 && !listError && (
          <PanelEmptyState icon={<ScenarioIcon />}>
            <span className="block">No scenarios found</span>
            <span className="block">Make one with New scenario, or save a recording as one.</span>
          </PanelEmptyState>
        )}
        {scenarios.length > 0 && (
          <LList>
            {scenarios.map((file) => {
              const isLoading = loading === file.fileName;
              return (
                <div
                  key={file.fileName}
                  className="flex items-center gap-1 border-t border-border-soft first:border-t-0"
                >
                  <button
                    type="button"
                    className={cn(
                      "grid min-w-0 flex-1 grid-cols-[3px_1fr_auto] items-center gap-2.5 px-2 py-[9px] text-left transition-colors duration-fast ease-standard hover:bg-foreground/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-transparent disabled:cursor-default disabled:opacity-60",
                      isLoading && "bg-accent/10"
                    )}
                    onClick={() => loadScenario(file.fileName)}
                    disabled={isLoading || isActive || file.error !== undefined}
                    aria-label={`Load scenario ${file.fileName}`}
                  >
                    <span
                      className={cn(
                        "h-full min-h-[26px] w-[3px] rounded-[2px]",
                        isLoading ? "bg-accent" : file.error ? "bg-status-error" : "bg-border"
                      )}
                    />
                    <div className="min-w-0">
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
                          "mt-0.5 flex flex-wrap gap-x-2 text-micro text-muted-foreground"
                        )}
                        title={`${formatFileSize(file.fileSize)}, saved ${formatDate(file.modifiedAt)}`}
                      >
                        <span className="truncate">{file.fileName}</span>
                        {file.duration !== undefined && <span>{formatSeconds(file.duration)}</span>}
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

function RunProgress({
  label,
  percent,
  left,
  right,
}: {
  label: string;
  percent: number;
  left: string;
  right: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-between gap-3 font-mono text-xs tabular-nums text-muted-foreground">
        <span className="min-w-0 truncate">{left}</span>
        <span className="shrink-0">{right}</span>
      </div>
      <div
        className="h-[5px] overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-normal ease-standard"
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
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
        <Button size="sm" onClick={showDraft}>
          Edit draft
        </Button>
      </div>
    </section>
  );
}
