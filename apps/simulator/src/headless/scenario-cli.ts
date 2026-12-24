import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { z } from "zod";
import { scenarioSchema } from "../modules/scenario/types";
import type { Scenario } from "../modules/scenario/types";
import { config } from "../utils/config";
import { scenarioWarnings } from "../modules/scenario/warnings";
import { MapLibrary } from "../modules/maps/MapLibrary";
import { ScenarioRunner } from "./ScenarioRunner";
import type { ScenarioRunObserver, ScenarioRunReport } from "./ScenarioRunner";
import { ScenarioRecorder } from "./ScenarioRecorder";
import { ScenarioAreaCheck } from "./scenarioArea";
import { TelemetryPusher } from "./TelemetryPusher";
import {
  DISPATCH_USAGE,
  RUN_STRATEGIES,
  UsageError,
  dispatchSettings,
  oneOf,
  readDispatchArg,
} from "./dispatchArgs";
import type { DispatchArgs, RunStrategy } from "./dispatchArgs";
import { gradeReport, toJUnit, toMarkdown, toText } from "./reporters";

/**
 * Files shipped with the CLI: next to the bundle in the packaged CLI
 * (`packages/cli/dist`), else `apps/simulator`.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIPPED_ROOT = [HERE, path.join(HERE, "..", "..")].find((dir) =>
  fs.existsSync(path.join(dir, "assets", "default-map"))
);

/** Where a bare scenario name (`rush-hour`) is looked up. */
const SCENARIO_DIRS = [
  path.resolve("data/scenarios"),
  ...(SHIPPED_ROOT ? [path.join(SHIPPED_ROOT, "data", "scenarios")] : []),
];

/** The small demo map, so a run needs no setup. */
const BUNDLED_NETWORK = SHIPPED_ROOT
  ? path.join(SHIPPED_ROOT, "assets", "default-map", "network.geojson")
  : null;

/** Exit codes. 1 = the scenario ran and failed; 2 = it could not be run. */
export const EXIT_PASS = 0;
export const EXIT_ASSERTION_FAILURE = 1;
export const EXIT_USAGE = 2;

const USAGE = `Usage: moveet run <scenario.json|name> [options]
       (inside the repo: npm run scenario -- <scenario.json|name> [options])

Runs a scenario headlessly on simulated time and grades it against the
assertions in the file. Exits ${EXIT_PASS} when it passed, ${EXIT_ASSERTION_FAILURE} when an assertion failed
(or a scenario action threw, or a route search broke down), ${EXIT_USAGE} when the
scenario could not be run.

Run:
  --vehicles <n>      Synthetic vehicles seeded before the timeline (default 0)
  --step-ms <n>       Simulated ms per step (default 1000)
  --seed <n>          RNG seed (default 1)
  --max-seconds <n>   Cap simulated seconds, overriding the scenario duration
  --network <path>    GeoJSON road network, or "bundled" for the demo map
                      (default: the active library map if there is one, else bundled)
  --allow-off-map     Snap positions outside the map to its edge instead of refusing

Dispatching:
  --strategy <name>          Dispatch every job by nearest, best_eta, insertion or
                             external, whatever the scenario says
${DISPATCH_USAGE}

Grading and reports:
  --require-assertions  Fail a scenario that has no assertions
  --report <path>     Write the full JSON report to a file
  --junit <path>      Write a JUnit XML report
  --markdown <path>   Write a Markdown summary
  --json              Print the JSON report to stdout instead of a summary

Recording (replay it from the UI):
  --record <path>             Save a recording of the run
  --record-on-failure <path>  Save one only when the run fails

System under test:
  --adapter <url>     Push telemetry to a Moveet adapter during the run
                      (its API_TOKEN, if any, goes in ADAPTER_API_TOKEN)
  --pace <n>          Simulated seconds per real second, 0 = as fast as possible
                      (default: 1 with --adapter, else 0)

  -h, --help          Show this help
`;

interface CliOptions extends DispatchArgs {
  file: string;
  strategy?: RunStrategy;
  vehicles?: number;
  stepMs?: number;
  seed?: number;
  maxSeconds?: number;
  network?: string;
  allowOffMap?: boolean;
  requireAssertions?: boolean;
  report?: string;
  junit?: string;
  markdown?: string;
  record?: string;
  recordOnFailure?: string;
  adapter?: string;
  pace?: number;
  json: boolean;
}

/** `--help`: prints the usage, and is not a failure. */
class HelpRequested extends UsageError {}

/** The adapter base URL, normalised. Credentials are refused: they would end up in the reports. */
function parseAdapterUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError("--adapter requires an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UsageError("--adapter requires an http(s) URL");
  }
  if (url.username || url.password) {
    throw new UsageError("--adapter must not contain credentials");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function parseArgs(argv: string[]): CliOptions {
  const positional: string[] = [];
  const opts: Partial<CliOptions> = { json: false };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const numeric = (name: string): number => {
      const raw = argv[++i];
      const value = Number(raw);
      if (raw === undefined || !Number.isFinite(value)) {
        throw new UsageError(`${name} requires a number`);
      }
      return value;
    };
    const text = (name: string): string => {
      const raw = argv[++i];
      if (raw === undefined) throw new UsageError(`${name} requires a value`);
      return raw;
    };

    if (readDispatchArg(arg, opts, text)) continue;
    switch (arg) {
      case "--strategy":
        opts.strategy = oneOf(arg, text(arg), RUN_STRATEGIES);
        break;
      case "--vehicles":
        opts.vehicles = numeric(arg);
        break;
      case "--step-ms":
        opts.stepMs = numeric(arg);
        break;
      case "--seed":
        opts.seed = numeric(arg);
        break;
      case "--max-seconds":
        opts.maxSeconds = numeric(arg);
        break;
      case "--network":
        opts.network = text(arg);
        break;
      case "--allow-off-map":
        opts.allowOffMap = true;
        break;
      case "--require-assertions":
        opts.requireAssertions = true;
        break;
      case "--report":
        opts.report = text(arg);
        break;
      case "--junit":
        opts.junit = text(arg);
        break;
      case "--markdown":
        opts.markdown = text(arg);
        break;
      case "--record":
        opts.record = text(arg);
        break;
      case "--record-on-failure":
        opts.recordOnFailure = text(arg);
        break;
      case "--adapter":
        opts.adapter = parseAdapterUrl(text(arg));
        break;
      case "--pace":
        opts.pace = numeric(arg);
        if (opts.pace < 0) throw new UsageError("--pace must be 0 or more");
        break;
      case "--json":
        opts.json = true;
        break;
      case "-h":
      case "--help":
        throw new HelpRequested(USAGE);
      default:
        if (arg.startsWith("-")) throw new UsageError(`Unknown option: ${arg}`);
        positional.push(arg);
    }
  }

  if (positional.length === 0) throw new UsageError(USAGE);
  if (positional.length > 1) {
    throw new UsageError(`Expected one scenario file, got ${positional.length}`);
  }
  if (opts.record && opts.recordOnFailure) {
    throw new UsageError("Use either --record or --record-on-failure");
  }
  if (opts.vehicles !== undefined && (!Number.isInteger(opts.vehicles) || opts.vehicles < 0)) {
    throw new UsageError("--vehicles must be a whole number, 0 or more");
  }

  return { ...opts, file: positional[0], json: opts.json ?? false };
}

/**
 * Resolves a scenario argument to a readable path: an explicit path as given,
 * or a bare name looked up in `data/scenarios` and then among the scenarios
 * shipped with the CLI (with or without `.json`).
 */
export function resolveScenarioPath(file: string): string {
  const candidates = [
    file,
    ...SCENARIO_DIRS.flatMap((dir) => [path.join(dir, file), path.join(dir, `${file}.json`)]),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return path.resolve(candidate);
  }
  throw new UsageError(`Scenario not found: ${file} (looked in ., ${SCENARIO_DIRS.join(", ")})`);
}

/** The network to run on and the name the reports give it. */
function resolveNetwork(network: string | undefined): { file: string; label: string } | null {
  const bundled = BUNDLED_NETWORK ? { file: BUNDLED_NETWORK, label: "bundled demo map" } : null;
  if (network === "bundled") return bundled;
  if (network) return { file: network, label: network };
  const library = new MapLibrary(config.mapsDir);
  const active = library.activeNetworkPath();
  return active ? { file: active, label: `${library.getActiveId()} (map library)` } : bundled;
}

/** Reads the scenario and finds its road network, or says what is wrong with them. */
export function loadInput(
  options: { file: string; network?: string },
  out: (line: string) => void
): { scenario: Scenario; network: { file: string; label: string } } | null {
  let scenario: Scenario;
  try {
    const scenarioPath = resolveScenarioPath(options.file);
    scenario = scenarioSchema.parse(JSON.parse(fs.readFileSync(scenarioPath, "utf-8")));
    // On stderr, so that --json output stays parseable.
    for (const { message } of scenarioWarnings(scenario)) console.error(`Warning: ${message}`);
  } catch (error) {
    const reason =
      error instanceof z.ZodError
        ? `invalid scenario\n${z.prettifyError(error)}`
        : error instanceof Error
          ? error.message
          : String(error);
    out(`Could not load scenario: ${reason}`);
    return null;
  }

  const network = resolveNetwork(options.network);
  if (!network) {
    out(`No --network given and no active map in ${config.mapsDir}`);
    return null;
  }
  if (!fs.existsSync(network.file)) {
    out(`Road network not found: ${network.file}`);
    return null;
  }
  return { scenario, network };
}

export function writeReport(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, contents);
}

/**
 * CLI body. Returns the process exit code instead of calling `process.exit`, so
 * the whole thing is testable in-process.
 */
export async function main(
  argv: string[],
  out: (line: string) => void = console.log
): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    out(error instanceof Error ? error.message : String(error));
    return error instanceof HelpRequested ? EXIT_PASS : EXIT_USAGE;
  }

  const input = loadInput(options, out);
  if (!input) return EXIT_USAGE;
  const { scenario, network } = input;

  const seed = options.seed ?? 1;
  const stepMs = options.stepMs ?? 1000;
  const pace = options.pace ?? (options.adapter ? 1 : 0);
  const recordPath = options.record ?? options.recordOnFailure;

  const observers: ScenarioRunObserver[] = [];
  if (!options.allowOffMap) observers.push(new ScenarioAreaCheck(scenario));
  const recorder = recordPath ? new ScenarioRecorder({ path: recordPath, stepMs, seed }) : null;
  if (recorder) observers.push(recorder);
  const telemetry =
    options.adapter || pace > 0 ? new TelemetryPusher({ url: options.adapter, pace }) : null;
  if (telemetry) observers.push(telemetry);

  let run: ScenarioRunReport;
  try {
    run = await new ScenarioRunner({
      scenario,
      geojsonPath: network.file,
      vehicles: options.vehicles,
      stepMs,
      seed,
      maxSimSeconds: options.maxSeconds,
      observers,
      strategy: options.strategy,
      dispatch: dispatchSettings(options),
    }).run();
  } catch (error) {
    out(`Scenario run failed: ${error instanceof Error ? error.message : String(error)}`);
    // Whatever was captured before the run broke is the best evidence of why.
    const saved = recorder?.finish(true);
    if (saved) out(`Recording: ${saved}`);
    return EXIT_USAGE;
  }

  const report = gradeReport(run, {
    map: network.label,
    requireAssertions: options.requireAssertions,
    telemetry: telemetry?.stats,
  });

  try {
    const recording = recorder?.finish(options.record !== undefined || !report.passed);
    if (recording) report.recording = recording;
    if (options.report) writeReport(options.report, `${JSON.stringify(report, null, 2)}\n`);
    if (options.junit) writeReport(options.junit, toJUnit(report));
    if (options.markdown) writeReport(options.markdown, toMarkdown(report));
  } catch (error) {
    out(toText(report));
    out(`Could not write a report: ${error instanceof Error ? error.message : String(error)}`);
    return EXIT_USAGE;
  }
  out(options.json ? JSON.stringify(report, null, 2) : toText(report));

  return report.passed ? EXIT_PASS : EXIT_ASSERTION_FAILURE;
}

/**
 * Only self-executes when run as a script, so importing this module in a test
 * doesn't run a scenario or kill the process.
 */
const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error);
      process.exit(EXIT_USAGE);
    });
}
