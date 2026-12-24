/**
 * Child process that runs one scenario headlessly, from a seed.
 *
 * It is the `moveet run` runner. It parses the road network and simulates as
 * fast as it can, which would hold up the live simulation, so it does that in a
 * process of its own. `repeatableRunner` forks this file, sends one `start`
 * message and listens for `progress`, then `done` or `error`. The settings
 * (the external dispatcher among them) come from the environment, as in the
 * server.
 *
 * Bundled by `scripts/build-worker.mjs` into `dist/workers/scenario-run-child.mjs`.
 */
import type { ScenarioRunStrategy } from "@moveet/shared-types";
import { ScenarioRunner, type ScenarioRunReport } from "../headless/ScenarioRunner";
import { ScenarioAreaCheck } from "../headless/scenarioArea";
import { scenarioSchema, type Scenario } from "../modules/scenario/types";

export interface ScenarioRunRequest {
  scenario: Scenario;
  geojsonPath: string;
  seed: number;
  vehicles: number;
  strategy?: ScenarioRunStrategy;
}

export type ScenarioRunMessage =
  | { type: "progress"; progress: number }
  | { type: "done"; report: ScenarioRunReport }
  | { type: "error"; message: string };

function send(message: ScenarioRunMessage): Promise<void> {
  return new Promise((resolve) => {
    if (!process.send) return resolve();
    process.send(message, undefined, {}, () => resolve());
  });
}

async function run({ scenario: json, ...request }: ScenarioRunRequest): Promise<ScenarioRunReport> {
  const scenario = scenarioSchema.parse(json);
  let percent = 0;
  return new ScenarioRunner({
    ...request,
    scenario,
    observers: [
      new ScenarioAreaCheck(scenario, "Switch to the map it was written for."),
      {
        onStep: (simMs) => {
          const now = Math.floor(simMs / 10 / scenario.duration);
          if (now === percent) return;
          percent = now;
          void send({ type: "progress", progress: Math.min(1, now / 100) });
        },
      },
    ],
  }).run();
}

process.once("message", (message: { type?: string; request?: ScenarioRunRequest }) => {
  if (message?.type !== "start" || !message.request) return;
  run(message.request)
    .then((report) => send({ type: "done", report }))
    .catch((error: unknown) =>
      send({ type: "error", message: error instanceof Error ? error.message : String(error) })
    )
    .finally(() => process.exit(0));
});

// The server going away must not leave a run behind.
process.on("disconnect", () => process.exit(1));
