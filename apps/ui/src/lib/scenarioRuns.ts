import type { StatusTone } from "@/Dock/DockPanelKit";
import type { ScenarioAssertionState, ScenarioRunResult, ScenarioVerdict } from "@/types";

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
