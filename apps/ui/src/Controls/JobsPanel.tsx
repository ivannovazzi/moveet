import { Fragment, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { formatSimulatedTime, simulatedNow } from "@/lib/simulatedTime";
import { showOnMap } from "@/lib/mapFocus";
import { Button, SquaredButton } from "@/components/Inputs";
import { Input } from "@/components/ui/input";
import { Chip, Eyebrow, LList, LRow, SegTabs, Tag, mono, type SevTone } from "@/Dock/DockPanelKit";
import { useExternalDispatcher } from "@/hooks/useExternalDispatcher";
import { usePlaceName } from "@/hooks/usePlaceName";
import JobDetailsForm, { jobDetailsError } from "./jobs/JobDetailsForm";
import { PanelEmptyState, PanelErrorState } from "./PanelPrimitives";
import { JobIcon, Reset } from "@/components/Icons";
import type { JobAssignmentStrategy, JobDTO, JobStatus } from "@/types";
import type { JobDraft } from "@/hooks/useJobDraft";
import type { JobCounts } from "@/hooks/useJobs";
import { isJobLive } from "@/hooks/useJobs";

/** Operator-facing status wording. The wire values are snake_case internals. */
const STATUS_LABEL: Record<JobStatus, string> = {
  pending: "Queued",
  assigned: "Assigned",
  en_route: "To pickup",
  on_scene: "On scene",
  transporting: "Carrying",
  complete: "Complete",
  cancelled: "Cancelled",
  failed: "Failed",
};

/**
 * Status → row tone. Deliberately three-tier rather than one colour per status:
 * the operator's question is "is this job fine, does it need watching, or is it
 * broken", and eight hues answer a question nobody asked.
 */
const STATUS_TONE: Record<JobStatus, SevTone> = {
  pending: "idle",
  assigned: "accent",
  en_route: "accent",
  on_scene: "warn",
  transporting: "accent",
  complete: "ok",
  cancelled: "idle",
  failed: "error",
};

interface Strategy {
  value: JobAssignmentStrategy;
  label: string;
  hint: string;
}

/** Only when the simulator has one: it refuses jobs for a dispatcher it does not know. */
const EXTERNAL: Strategy = {
  value: "external",
  label: "External",
  hint: "Your own dispatcher decides",
};

const STRATEGIES: Strategy[] = [
  { value: "nearest", label: "Nearest", hint: "Closest free vehicle by distance" },
  { value: "best_eta", label: "Best ETA", hint: "Lowest driving time — pathfinds candidates" },
  {
    value: "insertion",
    label: "Insertion",
    hint: "Fits the job into a route where it costs least; vehicles can carry several",
  },
];

/** `mm:ss`, or `+mm:ss` once the deadline has passed. */
function formatCountdown(deadline: number, now: number): string {
  const deltaMs = deadline - now;
  const late = deltaMs < 0;
  const totalSeconds = Math.floor(Math.abs(deltaMs) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${late ? "+" : ""}${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatEta(seconds?: number): string | null {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.round(seconds / 60)}m`;
}

/**
 * The ETA left now. The simulator gives it once, at the assignment, so it is
 * counted down from there.
 */
function etaLeft(stop: string, job: JobDTO, seconds: number | undefined, now: number) {
  if (seconds == null) return null;
  const left = job.assignedAt === undefined ? seconds : seconds - (now - job.assignedAt) / 1000;
  return left > 0 ? `${stop} in ${formatEta(left)}` : `${stop} due`;
}

/** One-line "what this job is doing right now" summary under the route. */
function jobProgress(job: JobDTO, now: number): string {
  if (job.status === "pending") {
    return job.error ?? "Queued — waiting for a vehicle";
  }
  if (job.status === "failed") return job.error ?? "Assignment failed";

  const unit = job.vehicleName ?? "unassigned";
  if (job.status === "en_route") {
    const eta = etaLeft("pickup", job, job.etaToPickupSeconds, now);
    return eta ? `${unit} · ${eta}` : unit;
  }
  if (job.status === "transporting") {
    const eta = etaLeft("dropoff", job, job.etaToDropoffSeconds, now);
    return eta ? `${unit} · ${eta}` : unit;
  }
  if (job.status === "complete" && job.completedAt !== undefined) {
    return `${unit} · delivered at ${formatSimulatedTime(job.completedAt)}`;
  }
  return unit;
}

/** When a window opens and closes; `+m:ss` for how long ago it closed. */
function formatWindow({ start, end }: { start?: number; end?: number }, now: number): string {
  const opens =
    start !== undefined && start > now ? `opens in ${formatCountdown(start, now)}` : null;
  const closes = end === undefined ? null : `closes ${formatCountdown(end, now)}`;
  return [opens, closes].filter(Boolean).join(", ") || "open";
}

/** What a stop of a job is about, beyond where it is. Empty when there is nothing to say. */
function stopFacts(kind: string, stop: JobDTO["pickup"], live: boolean, now: number): string[] {
  const facts: string[] = [];
  if (stop.arrivedAt === undefined) {
    if (live && stop.sequence !== undefined) facts.push(`stop ${stop.sequence}`);
    if (live && stop.window) facts.push(formatWindow(stop.window, now));
  } else if (stop.lateSeconds) {
    facts.push(`${formatEta(stop.lateSeconds)} late`);
  }
  return facts.length === 0 ? [] : [`${kind} ${facts.join(", ")}`];
}

/**
 * Load, place in the vehicle's round and time windows. Null for a plain job,
 * whose row says it all: these only matter when vehicles share or stops have
 * hours.
 */
function jobDetails(job: JobDTO, live: boolean, now: number): string | null {
  const { pickup, dropoff } = job;
  const shared = (dropoff.sequence ?? 0) > 2 || (pickup.sequence ?? 0) > 1;
  const plain = (stop: JobDTO["pickup"]) => (shared ? stop : { ...stop, sequence: undefined });
  const parts = [
    ...((job.demand ?? 1) > 1 ? [`Load ${job.demand}`] : []),
    ...stopFacts("Pickup", plain(pickup), live, now),
    ...stopFacts("Dropoff", plain(dropoff), live, now),
  ];
  return parts.length === 0 ? null : parts.join(" · ");
}

export interface JobsPanelProps {
  jobs: JobDTO[];
  counts: JobCounts;
  draft: JobDraft;
  onCancelJob: (id: string) => Promise<void>;
  onDeleteJob: (id: string) => Promise<void>;
  /** Re-target a job: re-run a strategy, or name a vehicle (manual). */
  onAssignJob: (
    id: string,
    body: { vehicleId?: string; strategy?: JobAssignmentStrategy }
  ) => Promise<void>;
  /** Roster used to offer a specific vehicle when reassigning. */
  vehicles: { id: string; name: string }[];
  /** vehicleId → the live job it is carrying, so busy units aren't offered. */
  jobByVehicleId: Map<string, JobDTO>;
  error?: string | null;
}

/**
 * Statuses that can still be re-targeted. Once the load is on board, swapping
 * units would be a different job — the simulator rejects it, so don't offer it.
 */
const REASSIGNABLE: ReadonlySet<JobStatus> = new Set<JobStatus>([
  "pending",
  "assigned",
  "en_route",
]);

type BoardView = "active" | "done";

/** Newest first: the job just created, or just finished, is the one being watched. */
function newestFirst(jobs: JobDTO[]): JobDTO[] {
  const at = (job: JobDTO) => job.completedAt ?? job.createdAt;
  return jobs.sort((a, b) => at(b) - at(a));
}

/**
 * The job board: create a pickup/dropoff job by clicking the map twice, then
 * watch each job move through its lifecycle with a live SLA countdown.
 *
 * Finished jobs are on a tab of their own. They only ever pile up, and among
 * them the few that still need watching could not be found.
 *
 * Rendered as the Fleet panel's "Jobs" tab — jobs are dispatch work, and putting
 * them beside the vehicle list keeps "who is free" and "what needs doing" in one
 * place.
 */
export default function JobsPanel({
  jobs,
  counts,
  draft,
  onCancelJob,
  onDeleteJob,
  onAssignJob,
  vehicles,
  jobByVehicleId,
  error,
}: JobsPanelProps) {
  const [now, setNow] = useState(() => simulatedNow());
  /** Job whose reassign control is expanded, if any. */
  const [reassigningId, setReassigningId] = useState<string | null>(null);

  // One shared 1 Hz tick drives every countdown; no timer per row.
  useEffect(() => {
    if (counts.live === 0) return;
    const interval = setInterval(() => setNow(simulatedNow()), 1000);
    return () => clearInterval(interval);
  }, [counts.live]);

  const external = useExternalDispatcher();
  const strategies = external ? [...STRATEGIES, EXTERNAL] : STRATEGIES;
  const { strategy: chosenStrategy, setStrategy } = draft;
  useEffect(() => {
    // The simulator came back without its dispatcher.
    if (external === false && chosenStrategy === "external") setStrategy("nearest");
  }, [external, chosenStrategy, setStrategy]);

  const place = usePlaceName();
  const active = newestFirst(jobs.filter(isJobLive));
  const done = newestFirst(jobs.filter((job) => !isJobLive(job)));
  const [chosenView, setView] = useState<BoardView | null>(null);
  // Until someone picks: the live jobs, unless only finished ones are left.
  const view = chosenView ?? (active.length === 0 && done.length > 0 ? "done" : "active");
  const shown = view === "active" ? active : done;

  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-2.5 px-[15px] pb-3 pt-1">
        <div className="flex items-center justify-between gap-2">
          <Eyebrow>Assignment</Eyebrow>
          <div
            className="flex flex-wrap justify-end gap-1"
            role="group"
            aria-label="Assignment strategy"
          >
            {strategies.map((option) => (
              <Chip
                key={option.value}
                pressed={draft.strategy === option.value}
                title={option.hint}
                onClick={() => draft.setStrategy(option.value)}
              >
                {option.label}
              </Chip>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label className="flex flex-1 items-center gap-2 text-micro text-muted-foreground">
            <span className="whitespace-nowrap">SLA (min)</span>
            <Input
              type="number"
              min={1}
              max={1440}
              value={draft.slaMinutes}
              aria-label="SLA budget in minutes"
              onChange={(e) => {
                // An empty field is mid-edit, not "zero minutes" — keep the last
                // committed value rather than pushing 0 into the draft.
                if (e.target.value === "") return;
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) draft.setSlaMinutes(parsed);
              }}
              className={cn(mono, "h-7 w-16 text-meta")}
            />
          </label>
          {draft.active ? (
            <Button variant="outline" size="sm" onClick={draft.cancel}>
              Cancel
            </Button>
          ) : (
            <Button
              id="new-job"
              variant="default"
              size="sm"
              onClick={draft.start}
              isDisabled={draft.submitting || jobDetailsError(draft.details) !== null}
              aria-label="New job"
            >
              {draft.submitting ? "Creating…" : "New job"}
            </Button>
          )}
        </div>

        <JobDetailsForm details={draft.details} onChange={draft.setDetails} />

        {draft.active && (
          <p
            className="rounded-md border border-accent/35 bg-accent/[0.07] px-2.5 py-1.5 text-meta text-foreground"
            role="status"
          >
            {draft.stage === "pickup"
              ? "Click the map to set the pickup."
              : "Click the map to set the dropoff. Esc cancels."}
          </p>
        )}
      </div>

      {error ? (
        <div className="px-[15px] pb-2">
          <PanelErrorState>{error}</PanelErrorState>
        </div>
      ) : null}

      {jobs.length > 0 && (
        <SegTabs
          tabs={[
            { value: "active", label: "Active", count: active.length },
            { value: "done", label: "Done", count: done.length },
          ]}
          value={view}
          onChange={setView}
          ariaLabel="Jobs shown"
        />
      )}
      {jobs.length > 0 && shown.length === 0 && (
        <p className="px-[15px] pb-3 text-meta text-muted-foreground">
          {view === "active" ? "No active jobs." : "No finished jobs yet."}
        </p>
      )}

      {jobs.length === 0 && !error ? (
        <div className="px-[15px] pb-3">
          <PanelEmptyState icon={<JobIcon />}>
            No jobs yet. Press New job to place a pickup and a dropoff.
          </PanelEmptyState>
        </div>
      ) : null}

      <LList className="px-2 pb-2.5 pt-0">
        {shown.map((job) => {
          const live = isJobLive(job);
          const tone: SevTone = job.slaBreached && live ? "error" : STATUS_TONE[job.status];
          const reassignable = REASSIGNABLE.has(job.status);
          const details = jobDetails(job, live, now);
          const route = `${place(job.pickup.position, job.pickup.label)} to ${place(
            job.dropoff.position,
            job.dropoff.label
          )}`;
          return (
            <Fragment key={job.id}>
              <LRow
                tone={tone}
                onSelect={() => showOnMap(job.pickup.position, job.dropoff.position)}
                selectLabel={`Show ${job.reference} on the map`}
                primary={
                  <span className="flex items-center gap-1.5">
                    <span className={mono}>{job.reference}</span>
                    {job.slaBreached && <Tag tone="error">Late</Tag>}
                  </span>
                }
                secondary={
                  <>
                    <span className="block truncate font-sans text-foreground/85">{route}</span>
                    <span className="block whitespace-normal">{jobProgress(job, now)}</span>
                    {details && (
                      <span
                        className="block whitespace-normal text-micro"
                        data-testid="job-details"
                      >
                        {details}
                      </span>
                    )}
                  </>
                }
                meta={
                  <>
                    <Tag tone={tone}>{STATUS_LABEL[job.status]}</Tag>
                    {live && (
                      <span
                        className={cn(
                          mono,
                          "whitespace-nowrap text-meta",
                          job.slaBreached ? "text-status-error" : "text-muted-foreground"
                        )}
                        title="Time remaining against the SLA deadline"
                      >
                        {formatCountdown(job.slaDeadline, now)}
                      </span>
                    )}
                    {reassignable && (
                      <SquaredButton
                        className="flex-shrink-0"
                        icon={<Reset />}
                        variant="ghost"
                        active={reassigningId === job.id}
                        aria-label={`Reassign job ${job.reference}`}
                        aria-expanded={reassigningId === job.id}
                        title="Reassign to another vehicle or re-run the search"
                        onClick={() =>
                          setReassigningId((prev) => (prev === job.id ? null : job.id))
                        }
                      />
                    )}
                    {live ? (
                      <SquaredButton
                        className="flex-shrink-0"
                        icon={<span aria-hidden="true">×</span>}
                        variant="ghost"
                        tone="danger"
                        aria-label={`Cancel job ${job.reference}`}
                        title="Cancel job"
                        onClick={() => onCancelJob(job.id)}
                      />
                    ) : (
                      <SquaredButton
                        className="flex-shrink-0"
                        icon={<span aria-hidden="true">×</span>}
                        variant="ghost"
                        aria-label={`Remove job ${job.reference}`}
                        title="Remove from board"
                        onClick={() => onDeleteJob(job.id)}
                      />
                    )}
                  </>
                }
              />
              {reassigningId === job.id && (
                <ReassignRow
                  job={job}
                  vehicles={vehicles}
                  jobByVehicleId={jobByVehicleId}
                  strategies={strategies}
                  onAssign={async (body) => {
                    setReassigningId(null);
                    await onAssignJob(job.id, body);
                  }}
                />
              )}
            </Fragment>
          );
        })}
      </LList>
    </div>
  );
}

/**
 * Inline reassign control for a job that hasn't been picked up yet.
 *
 * Offers both shapes the API accepts: re-run a strategy (the simulator picks),
 * or name a vehicle (`manual`). Vehicles already carrying another job are left
 * out — the simulator answers those with a 409, and offering a choice that is
 * guaranteed to fail is worse than not offering it.
 */
function ReassignRow({
  job,
  vehicles,
  jobByVehicleId,
  strategies,
  onAssign,
}: {
  job: JobDTO;
  strategies: Strategy[];
  vehicles: { id: string; name: string }[];
  jobByVehicleId: Map<string, JobDTO>;
  onAssign: (body: { vehicleId?: string; strategy?: JobAssignmentStrategy }) => Promise<void>;
}) {
  const free = vehicles.filter((v) => {
    const holder = jobByVehicleId.get(v.id);
    return !holder || holder.id === job.id;
  });

  return (
    <div className="flex items-center gap-1.5 border-t border-border-soft px-2 py-2 pl-[13px]">
      <span className="text-micro text-muted-foreground">Reassign</span>
      <select
        defaultValue=""
        aria-label={`Reassign ${job.reference}`}
        onChange={(e) => {
          const value = e.target.value;
          if (!value) return;
          const strategy = strategies.find((s) => s.value === value);
          void onAssign(strategy ? { strategy: strategy.value } : { vehicleId: value });
        }}
        className={cn(
          "h-7 min-w-0 flex-1 rounded-md border border-border bg-transparent px-1.5 text-meta text-foreground",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        )}
      >
        <option value="">Choose…</option>
        {strategies.map((option) => (
          <option key={option.value} value={option.value}>
            Re-run {option.label}
          </option>
        ))}
        {free.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
    </div>
  );
}
