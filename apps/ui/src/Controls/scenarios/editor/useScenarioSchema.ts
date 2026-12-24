import { useCallback, useEffect, useState } from "react";
import client from "@/utils/client";
import { useReconnect } from "@/hooks/useReconnect";
import { loadFailure } from "@/lib/scenarioRuns";
import { indexIssues, type JsonSchema } from "@/lib/scenarioSchema";
import type { ScenarioDocument, ScenarioIssue } from "@/types";

const VALIDATE_DELAY_MS = 250;

/** The scenario format, asked from the simulator so that forms follow what it accepts. */
export function useScenarioSchema() {
  const [schema, setSchema] = useState<JsonSchema | null>(null);
  const [error, setError] = useState<string | null>(null);
  const read = useCallback(() => {
    setError(null);
    client.getScenarioSchema().then((res) => {
      if (res.data) setSchema(res.data);
      else setError(loadFailure("scenario format", res));
    });
  }, []);
  useEffect(() => read(), [read]);
  useReconnect(() => {
    if (!schema) read();
  });
  return { schema, error, retry: read };
}

export interface DraftValidation {
  /** `unknown`: the simulator could not be asked. */
  state: "checking" | "valid" | "invalid" | "unknown";
  issues: ReadonlyMap<string, string>;
  /** What the simulator will ignore. */
  warnings: ScenarioIssue[];
}

/** Checks the draft with the simulator's own schema, shortly after each change. */
export function useDraftValidation(doc: ScenarioDocument): DraftValidation {
  const [checked, setChecked] = useState<(DraftValidation & { doc: ScenarioDocument }) | null>(
    null
  );
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      const res = await client.validateScenario(doc);
      if (stale) return;
      const state = !res.data ? "unknown" : res.data.valid ? "valid" : "invalid";
      setChecked({
        doc,
        state,
        issues: indexIssues(res.data?.issues ?? []),
        warnings: res.data?.warnings ?? [],
      });
    }, VALIDATE_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [doc]);
  // Until the answer for this version arrives, the last messages stay up so
  // that they do not flicker with every key.
  return {
    state: checked?.doc === doc ? checked.state : "checking",
    issues: checked?.issues ?? new Map(),
    warnings: checked?.warnings ?? [],
  };
}
