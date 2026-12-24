import type { ScenarioIssue } from "@moveet/shared-types";
import type { Scenario } from "./types";

/** What a valid scenario holds that will be ignored. */
export function scenarioWarnings({ variables }: Pick<Scenario, "variables">): ScenarioIssue[] {
  if (Object.keys(variables ?? {}).length === 0) return [];
  return [
    {
      path: ["variables"],
      message:
        "variables have no effect: a scenario cannot refer to them. Write the values into its events.",
    },
  ];
}
