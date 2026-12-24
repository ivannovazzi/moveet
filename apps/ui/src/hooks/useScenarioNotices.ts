import { useEffect, useRef } from "react";
import client from "@/utils/client";
import { toast } from "@/lib/toast";
import { explainVerdict } from "@/lib/scenarioRuns";
import type { ScenarioEventPayload, ScenarioVerdict } from "@/types";
import type { DockNavigation } from "./useDockNavigation";
import { requestRun } from "./runFocus";

/** Long enough to read the result and reach for the button. */
const DURATION = 12_000;

const ENDED: Record<ScenarioVerdict, { words: string; kind: "success" | "error" | "info" }> = {
  passed: { words: "passed", kind: "success" },
  failed: { words: "failed", kind: "error" },
  not_graded: { words: "ended", kind: "info" },
  pending: { words: "ended", kind: "info" },
};

function tempoNote(tempo: ScenarioEventPayload["tempo"]): string {
  if (!tempo) return "";
  if (tempo.during !== tempo.after) return ` Tempo is back to ${tempo.after}×.`;
  return tempo.after > 1 ? ` Tempo is still ${tempo.after}×.` : "";
}

/**
 * Says that a scenario run ended, wherever in the console the user is, with a
 * way to its result. Mount it once.
 */
export function useScenarioNotices(open: DockNavigation["open"]): void {
  const latest = useRef(open);
  latest.current = open;

  useEffect(() => {
    const see = (runId?: string) =>
      runId
        ? {
            label: "See result",
            onClick: () => {
              requestRun(runId);
              latest.current("session", "runs");
            },
          }
        : undefined;

    const offLive = client.onScenarioEvent(({ type, name = "The scenario", run, tempo }) => {
      const options = { duration: DURATION, action: see(run?.runId) };
      if (type === "scenario:completed") {
        const { words, kind } = ENDED[run?.verdict ?? "not_graded"];
        const why = run ? ` ${explainVerdict(run)}` : "";
        toast[kind](`${name} ${words}.${why}${tempoNote(tempo)}`, options);
      } else if (type === "scenario:stopped" && tempo && tempo.during !== tempo.after) {
        // Whoever stopped it knows that; that it changed the tempo is news.
        toast.info(`${name} stopped.${tempoNote(tempo)}`, options);
      }
    });
    const offRepeatable = client.onRepeatableRun(
      ({ state, scenario, seed, verdict, runId, error }) => {
        const name = `${scenario} with seed ${seed}`;
        if (state === "completed") {
          const { words, kind } = ENDED[verdict ?? "not_graded"];
          toast[kind](`${name} ${words}.`, { duration: DURATION, action: see(runId) });
        } else if (state === "failed") {
          toast.error(`${name} could not run: ${error}`);
        }
      }
    );
    return () => {
      offLive();
      offRepeatable();
    };
  }, []);
}
