import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/input";
import { mono } from "@/Dock/DockPanelKit";
import { NO_JOB_DETAILS, type JobDetails, type StopDetails } from "@/hooks/useJobDraft";
import { cn } from "@/lib/utils";

type StopKind = "pickup" | "dropoff";

const STOPS: StopKind[] = ["pickup", "dropoff"];

const FIELDS: {
  key: keyof StopDetails;
  label: string;
  /** The accessible name, which has to say the stop and the unit too. */
  name: (stop: StopKind) => string;
  placeholder: Record<StopKind, string>;
}[] = [
  {
    key: "opensAfter",
    label: "Opens after",
    name: (stop) => `${stop === "pickup" ? "Pickup" : "Dropoff"} opens after, in minutes`,
    placeholder: { pickup: "any", dropoff: "any" },
  },
  {
    key: "closesAfter",
    label: "Closes after",
    name: (stop) => `${stop === "pickup" ? "Pickup" : "Dropoff"} closes after, in minutes`,
    placeholder: { pickup: "any", dropoff: "any" },
  },
  {
    key: "serviceMinutes",
    label: "Service time",
    name: (stop) => `Service time at the ${stop}, in minutes`,
    placeholder: { pickup: "default", dropoff: "0" },
  },
];

/** Why no job can be created with these details, or null. */
export function jobDetailsError(details: JobDetails): string | null {
  const stop = STOPS.find((kind) => {
    const { opensAfter = 0, closesAfter = Number.POSITIVE_INFINITY } = details[kind];
    return closesAfter < opensAfter;
  });
  return stop ? `The ${stop} closes before it opens.` : null;
}

function describeStop(kind: StopKind, stop: StopDetails): string | null {
  const { opensAfter, closesAfter, serviceMinutes } = stop;
  const opens = opensAfter === undefined ? "" : `from ${opensAfter}`;
  const closes = closesAfter === undefined ? "" : `${opens ? "to" : "by"} ${closesAfter}`;
  const parts = [
    opens || closes ? `${[opens, closes].filter(Boolean).join(" ")} min` : "",
    serviceMinutes === undefined ? "" : `takes ${serviceMinutes} min`,
  ].filter(Boolean);
  return parts.length > 0 ? `${kind} ${parts.join(", ")}` : null;
}

/** What differs from a plain job, in one line. Empty for a plain one. */
export function describeJobDetails({ demand, pickup, dropoff }: JobDetails): string {
  return [
    demand > 1 ? `Load ${demand}` : null,
    describeStop("pickup", pickup),
    describeStop("dropoff", dropoff),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** An emptied field means "not set"; anything that is not a number is ignored. */
function parse(value: string): number | undefined | null {
  if (value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Load, time windows and service times of the next jobs. Folded away, because
 * most jobs need none of it, but never silently: what is set shows in one line.
 */
export default function JobDetailsForm({
  details,
  onChange,
}: {
  details: JobDetails;
  onChange: (details: JobDetails) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const summary = describeJobDetails(details);
  const error = jobDetailsError(details);

  const setStop = (kind: StopKind, key: keyof StopDetails, value: string) => {
    const parsed = parse(value);
    if (parsed === null) return;
    const { [key]: _replaced, ...rest } = details[kind];
    onChange({ ...details, [kind]: parsed === undefined ? rest : { ...rest, [key]: parsed } });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-h-5 items-center gap-2 text-micro text-muted-foreground">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((shown) => !shown)}
          className={cn(
            "-ml-1 flex shrink-0 items-center gap-1 rounded-md px-1 py-0.5 font-medium",
            "transition-colors duration-fast ease-standard hover:text-foreground",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          )}
        >
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-3 transition-transform duration-fast ease-standard",
              !open && "-rotate-90"
            )}
          />
          More options
        </button>
        {!open && summary && <span className="min-w-0 flex-1 text-foreground">{summary}</span>}
        {summary && (
          <button
            type="button"
            onClick={() => onChange(NO_JOB_DETAILS)}
            className="ml-auto shrink-0 rounded-md px-1 py-0.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Clear
          </button>
        )}
      </div>

      {open && (
        <div id={id} className="flex flex-col gap-2 text-micro text-muted-foreground">
          <div className="grid grid-cols-[minmax(0,1fr)_4.5rem_4.5rem] items-center gap-x-2 gap-y-1.5">
            <label htmlFor={`${id}-load`}>Load</label>
            <Input
              id={`${id}-load`}
              type="number"
              min={1}
              step={1}
              value={details.demand}
              title="Vehicle capacity the job takes up. A car carries 4, a truck 20."
              onChange={(e) => {
                const demand = Math.round(Number(e.target.value));
                if (e.target.value !== "" && demand >= 1) onChange({ ...details, demand });
              }}
              className={cn(mono, "h-7 px-2 text-meta")}
            />
            <span />

            <span>In minutes</span>
            <span aria-hidden="true">Pickup</span>
            <span aria-hidden="true">Dropoff</span>
            {FIELDS.map(({ key, label, name, placeholder }) => (
              <div key={key} className="contents">
                <span aria-hidden="true">{label}</span>
                {STOPS.map((kind) => (
                  <Input
                    key={kind}
                    type="number"
                    min={0}
                    step="any"
                    aria-label={name(kind)}
                    aria-invalid={error !== null && key === "closesAfter" && error.includes(kind)}
                    placeholder={placeholder[kind]}
                    value={details[kind][key] ?? ""}
                    onChange={(e) => setStop(kind, key, e.target.value)}
                    className={cn(mono, "h-7 px-2 text-meta")}
                  />
                ))}
              </div>
            ))}
          </div>
          <p>Opening times count from the moment the job is created.</p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-micro text-status-error">
          {error}
        </p>
      )}
    </div>
  );
}
