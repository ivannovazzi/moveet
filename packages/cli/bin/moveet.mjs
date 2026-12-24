#!/usr/bin/env node
import { readFileSync } from "node:fs";

// The pretty-printing log transport is a development dependency and not shipped.
process.env.NODE_ENV = "production";
// Logs share stdout with the report, so they are opt-in: LOG_LEVEL=info moveet run ...
process.env.LOG_LEVEL ??= "silent";

const USAGE = `Usage: moveet run <scenario.json|name> [options]
       moveet benchmark <scenario.json|name> [options]

run        Runs a fleet scenario headlessly and grades it.
benchmark  Compares dispatch strategies, your own included, on one scenario.

See "moveet run --help" and "moveet benchmark --help".
`;

async function cli([command, ...args]) {
  switch (command) {
    case "run": {
      const { main } = await import("../dist/cli.js");
      return main(args);
    }
    case "benchmark": {
      const { main } = await import("../dist/benchmark.js");
      return main(args);
    }
    case "-v":
    case "--version":
      console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version);
      return 0;
    case "-h":
    case "--help":
      console.log(USAGE);
      return 0;
    default:
      console.error(command ? `Unknown command: ${command}\n\n${USAGE}` : USAGE);
      return 2;
  }
}

const code = await cli(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  return 2;
});
// Exit only once stdout is flushed: a large --json report may still be in the pipe.
process.stdout.write("", () => process.exit(code));
