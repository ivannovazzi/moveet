import type { StatusTone } from "@/Dock/DockPanelKit";
import type {
  ApiResponse,
  JobAssignmentStrategy,
  ScenarioAssertionState,
  ScenarioRunResult,
  ScenarioRunSummary,
  ScenarioVerdict,
} from "@/types";

export const VERDICT: Record<ScenarioVerdict, { label: string; tone: StatusTone }> = {
  pending: { label: "In progress", tone: "accent" },
  passed: { label: "Passed", tone: "ok" },
  failed: { label: "Failed", tone: "error" },
  not_graded: { label: "Not graded", tone: "idle" },
};

export const ASSERTION_STATE: Record<ScenarioAssertionState, { label: string; tone: StatusTone }> =
  {
    pending: { label: "Pending", tone: "accent" },
    passed: { label: "Pass", tone: "ok" },
    failed: { label: "Fail", tone: "error" },
    skipped: { label: "Skipped", tone: "idle" },
  };

export const STRATEGY: Record<JobAssignmentStrategy, string> = {
  nearest: "Nearest",
  best_eta: "Best ETA",
  insertion: "Insertion",
  external: "External dispatcher",
  manual: "Manual",
};

export const countOf = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

/** What a run was started with. Runs of an older simulator only have the seed. */
export function describeSetup({
  seed,
  setup,
}: Pick<ScenarioRunSummary, "seed" | "setup">): string[] {
  const seeded = seed === null ? "no seed" : `seed ${seed}`;
  if (!setup) return [seeded];
  const strategy = STRATEGY[setup.strategy];
  return [
    setup.mode === "live" ? "Live" : `Repeatable, ${seeded}`,
    setup.forced ? strategy : `${strategy} by default`,
    `${countOf(setup.vehicles, "vehicle")} at start`,
  ];
}

/** Why something from the simulator is not on screen, in words. */
export function loadFailure(what: string, { error, status }: ApiResponse<unknown>): string {
  // Browsers word a request that got no answer each in their own way.
  const unanswered = status === undefined && (!error || /fetch|network|load failed/i.test(error));
  return unanswered
    ? `Could not load the ${what}: the simulator does not answer. This loads by itself once it is back.`
    : `Could not load the ${what}: ${error}`;
}

/** One line on why the run got its verdict. */
export function explainVerdict(run: ScenarioRunResult): string {
  if (run.assertions.length === 0) {
    return "This scenario has no assertions, so its runs are not graded.";
  }
  if (run.outcome === "stopped") return "Stopped before the end, so it was not graded.";
  if (run.verdict === "pending") return "Values so far. Assertions are judged when the run ends.";
  const total = run.assertions.length;
  const passed = run.assertions.filter((a) => a.state === "passed").length;
  const held = `${passed} of ${total} assertion${total === 1 ? "" : "s"} held`;
  const errors = run.eventErrors.length;
  const searches = run.routing.failed;
  const broken = [
    ...(errors > 0 ? [`${errors} event${errors === 1 ? "" : "s"} failed to run`] : []),
    ...(searches > 0 ? [`${searches} route search${searches === 1 ? "" : "es"} failed`] : []),
  ];
  if (broken.length === 0) return `${held}.`;
  return broken.length === 1 ? `${held}, and ${broken[0]}.` : `${held}, ${broken.join(" and ")}.`;
}

/** A file name the simulator accepts, from any text. */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 80)
    .replace(/^-+|-+$/g, "");
  return slug || "scenario";
}

/** `m:ss`, for positions on a scenario timeline. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const ss = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** `spawn_vehicles` as "Spawn vehicles". */
export function humanize(key: string): string {
  const words = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
