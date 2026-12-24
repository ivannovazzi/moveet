import path from "path";
import { fileURLToPath } from "url";
import { config } from "../utils/config";
import { runBenchmark, toTable } from "./benchmark";
import type { BenchmarkReport } from "./benchmark";
import {
  DISPATCH_USAGE,
  RUN_STRATEGIES,
  UsageError,
  dispatchSettings,
  oneOf,
  readDispatchArg,
} from "./dispatchArgs";
import type { DispatchArgs, RunStrategy } from "./dispatchArgs";
import {
  EXIT_ASSERTION_FAILURE,
  EXIT_PASS,
  EXIT_USAGE,
  loadInput,
  writeReport,
} from "./scenario-cli";

const USAGE = `Usage: moveet benchmark <scenario.json|name> [options]
       (inside the repo: npm run benchmark -- <scenario.json|name> [options])

Runs the same seeded scenario once per dispatch strategy and prints how they
compare. Exits ${EXIT_PASS} when every run can be compared, ${EXIT_ASSERTION_FAILURE} when one had problems
(a scenario action or route search failed, a fallback did part of the external
dispatcher's work, or its plans were refused and left jobs undone), ${EXIT_USAGE} when it could not be run. The scenario's own
assertions do not affect it; each result says whether they held.

  --strategies <a,b>  Of nearest, best_eta, insertion, external
                      (default: all built-in ones, and external with a dispatcher URL)
${DISPATCH_USAGE}
  --vehicles <n>      Synthetic vehicles seeded before the timeline (default 0)
  --idle <what>       What vehicles without a job do: hold (default) or roam
  --seed <n>          RNG seed (default 1)
  --step-ms <n>       Simulated ms per step (default 1000)
  --max-seconds <n>   Cap simulated seconds, overriding the scenario duration
  --network <path>    GeoJSON road network, or "bundled" for the demo map
  --report <path>     Write the JSON report to a file
  --json              Print the JSON report instead of the table
  -h, --help          Show this help
`;

interface BenchmarkArgs extends DispatchArgs {
  file: string;
  strategies?: RunStrategy[];
  idle?: "hold" | "roam";
  vehicles?: number;
  seed?: number;
  stepMs?: number;
  maxSeconds?: number;
  network?: string;
  report?: string;
  json?: boolean;
}

export function parseBenchmarkArgs(argv: string[]): BenchmarkArgs {
  const files: string[] = [];
  const args: Omit<BenchmarkArgs, "file"> = {};
  const rest = [...argv];
  const text = (name: string): string => {
    const value = rest.shift();
    if (value === undefined) throw new UsageError(`${name} requires a value`);
    return value;
  };
  const numeric = (name: string, min: number): number => {
    const raw = text(name);
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isInteger(value) || value < min) {
      throw new UsageError(`${name} must be a whole number, ${min} or more`);
    }
    return value;
  };

  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (readDispatchArg(arg, args, text)) continue;
    switch (arg) {
      case "--strategies":
        args.strategies = [
          ...new Set(
            text(arg)
              .split(",")
              .map((name) => oneOf("--strategies", name.trim(), RUN_STRATEGIES))
          ),
        ];
        break;
      case "--idle":
        args.idle = oneOf(arg, text(arg), ["hold", "roam"] as const);
        break;
      case "--vehicles":
        args.vehicles = numeric(arg, 0);
        break;
      case "--seed":
        args.seed = numeric(arg, 0);
        break;
      case "--step-ms":
        args.stepMs = numeric(arg, 1);
        break;
      case "--max-seconds":
        args.maxSeconds = numeric(arg, 1);
        break;
      case "--network":
        args.network = text(arg);
        break;
      case "--report":
        args.report = text(arg);
        break;
      case "--json":
        args.json = true;
        break;
      default:
        if (arg.startsWith("-")) throw new UsageError(`Unknown option: ${arg}`);
        files.push(arg);
    }
  }
  if (files.length !== 1) {
    throw new UsageError(files.length === 0 ? USAGE : `Expected one scenario, got ${files.length}`);
  }
  return { ...args, file: files[0] };
}

/** CLI body; returns the exit code. */
export async function main(
  argv: string[],
  out: (line: string) => void = console.log
): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    out(USAGE);
    return EXIT_PASS;
  }
  let report: BenchmarkReport;
  let args: BenchmarkArgs;
  try {
    args = parseBenchmarkArgs(argv);
    const hasDispatcher = Boolean(args.dispatchUrl ?? config.externalDispatchUrl);
    const strategies =
      args.strategies ?? RUN_STRATEGIES.filter((name) => name !== "external" || hasDispatcher);
    if (strategies.includes("external") && !hasDispatcher) {
      throw new UsageError("The external strategy needs --dispatch-url or EXTERNAL_DISPATCH_URL");
    }
    const input = loadInput(args, out);
    if (!input) return EXIT_USAGE;
    report = await runBenchmark({
      scenario: input.scenario,
      geojsonPath: input.network.file,
      map: input.network.label,
      strategies,
      vehicles: args.vehicles,
      seed: args.seed,
      stepMs: args.stepMs,
      maxSimSeconds: args.maxSeconds,
      dispatch: { ...dispatchSettings(args), idleVehicles: args.idle ?? "hold" },
      // On stderr, so that --json output stays parseable.
      onRun: (strategy) => console.error(`Running ${strategy} ...`),
    });
    if (args.report) writeReport(args.report, `${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    out(error instanceof Error ? error.message : String(error));
    return EXIT_USAGE;
  }
  out(args.json ? JSON.stringify(report, null, 2) : toTable(report));
  return report.results.some(({ problems }) => problems.length > 0)
    ? EXIT_ASSERTION_FAILURE
    : EXIT_PASS;
}

/** Only when run as a script, so that importing it in a test does nothing. */
if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error);
      process.exit(EXIT_USAGE);
    });
}
