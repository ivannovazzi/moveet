import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "fs";
import http from "http";
import type { AddressInfo } from "net";
import os from "os";
import path from "path";
import {
  EXIT_ASSERTION_FAILURE,
  EXIT_PASS,
  EXIT_USAGE,
  main,
  parseArgs,
  resolveScenarioPath,
} from "../headless/scenario-cli";
import type { ScenarioRunReport } from "../headless/ScenarioRunner";
import type { ScenarioCliReport } from "../headless/reporters";
import { ReplayManager } from "../modules/ReplayManager";
import { config } from "../utils/config";

const FIXTURE_PATH = path.join(__dirname, "fixtures", "integration-network.geojson");

const tmpFiles: string[] = [];

function tmpFile(contents: string, extension = ".json"): string {
  const file = path.join(os.tmpdir(), `scenario-cli-${process.pid}-${tmpFiles.length}${extension}`);
  fs.writeFileSync(file, contents);
  tmpFiles.push(file);
  return file;
}

function tmpPath(extension = ".json"): string {
  const file = path.join(
    os.tmpdir(),
    `scenario-cli-out-${process.pid}-${tmpFiles.length}${extension}`
  );
  tmpFiles.push(file);
  return file;
}

/** Collects the CLI's output so a test can assert on what an operator sees. */
function capture() {
  const lines: string[] = [];
  return { lines, out: (line: string) => lines.push(line) };
}

const scenarioJson = (assertions: unknown[], duration = 10) =>
  JSON.stringify({
    name: "cli-test",
    duration,
    events: [],
    assertions,
  });

afterEach(() => {
  for (const file of tmpFiles.splice(0)) {
    try {
      fs.rmSync(file);
    } catch {
      // never created / already gone
    }
  }
});

describe("parseArgs", () => {
  it("parses every option", () => {
    const opts = parseArgs([
      "my-scenario.json",
      "--vehicles",
      "12",
      "--step-ms",
      "500",
      "--seed",
      "9",
      "--max-seconds",
      "60",
      "--network",
      "net.geojson",
      "--report",
      "report.json",
      "--json",
    ]);

    expect(opts).toEqual({
      file: "my-scenario.json",
      vehicles: 12,
      stepMs: 500,
      seed: 9,
      maxSeconds: 60,
      network: "net.geojson",
      report: "report.json",
      json: true,
    });
  });

  it("defaults json off and leaves unset options undefined", () => {
    expect(parseArgs(["scenario.json"])).toEqual({ file: "scenario.json", json: false });
  });

  it("rejects unusable invocations", () => {
    expect(() => parseArgs([])).toThrow("Usage");
    expect(() => parseArgs(["--help"])).toThrow("Usage");
    expect(() => parseArgs(["a.json", "b.json"])).toThrow("Expected one scenario file");
    expect(() => parseArgs(["a.json", "--nope"])).toThrow("Unknown option: --nope");
    expect(() => parseArgs(["a.json", "--seed", "abc"])).toThrow("--seed requires a number");
    expect(() => parseArgs(["a.json", "--seed"])).toThrow("--seed requires a number");
    expect(() => parseArgs(["a.json", "--network"])).toThrow("--network requires a value");
    expect(() => parseArgs(["a.json", "--vehicles", "-1"])).toThrow("--vehicles must be");
    expect(() => parseArgs(["a.json", "--vehicles", "1.5"])).toThrow("--vehicles must be");
    expect(() => parseArgs(["a.json", "--pace", "-1"])).toThrow("--pace must be 0 or more");
    expect(() => parseArgs(["a.json", "--record", "x", "--record-on-failure", "y"])).toThrow(
      "Use either"
    );
  });
});

describe("parseArgs --adapter", () => {
  const adapter = (url: string) => parseArgs(["a.json", "--adapter", url]).adapter;

  it("normalises the base URL", () => {
    expect(adapter("http://localhost:5011/")).toBe("http://localhost:5011");
    expect(adapter("https://host/base/?x=1")).toBe("https://host/base");
  });

  it("refuses anything it could not push to or would leak into a report", () => {
    expect(() => adapter("localhost:5011")).toThrow("http(s) URL");
    expect(() => adapter("nope")).toThrow("http(s) URL");
    expect(() => adapter("http://user:secret@host")).toThrow("must not contain credentials");
  });
});

describe("dispatch options", () => {
  it("reads them", () => {
    expect(
      parseArgs([
        ...["a.json", "--strategy", "external", "--dispatch-url", "http://127.0.0.1:8080/hook"],
        ...["--dispatch-timeout-ms", "500", "--fallback", "none"],
      ])
    ).toMatchObject({
      strategy: "external",
      dispatchUrl: "http://127.0.0.1:8080/hook",
      dispatchTimeoutMs: 500,
      fallback: "none",
    });
    expect(() => parseArgs(["a.json", "--strategy", "manual"])).toThrow(
      "--strategy must be one of"
    );
    expect(() => parseArgs(["a.json", "--dispatch-url", "nope"])).toThrow("http(s) URL");
  });

  const oneJob = JSON.stringify({
    name: "one job",
    duration: 5,
    events: [
      {
        at: 1,
        action: {
          type: "create_job",
          strategy: "nearest",
          pickup: { lat: 45.5, lng: -73.57 },
          dropoff: { lat: 45.504, lng: -73.564 },
        },
      },
    ],
    assertions: [{ type: "dispatch_fallbacks" }],
  });

  it("overrides the scenario's strategy, and reports what the dispatcher did", async () => {
    // Nothing listens on port 1.
    const external = ["--strategy", "external", "--dispatch-url", "http://127.0.0.1:1"];
    const failed = await runCli(oneJob, ...external);
    expect(failed.code).toBe(EXIT_ASSERTION_FAILURE);
    expect(failed.report?.dispatch).toMatchObject({
      strategy: "external",
      external: { rounds: 1, failures: { unreachable: 1 }, fallbackJobs: 1 },
    });
    expect(failed.text).toContain(
      "External dispatcher: 1 rounds, 1 failed (1 unreachable), 0 plans refused, 1 jobs left"
    );
    expect(failed.text).not.toContain("127.0.0.1");

    const builtIn = await runCli(oneJob, "--strategy", "insertion");
    expect(builtIn.code).toBe(EXIT_PASS);
    expect(builtIn.report?.dispatch).toEqual({ strategy: "insertion" });
  });

  it("cannot dispatch externally without a dispatcher", async () => {
    const { code, text } = await runCli(oneJob, "--strategy", "external");
    expect(code).toBe(EXIT_USAGE);
    expect(text).toContain("needs a dispatcher URL");
  });
});

describe("resolveScenarioPath", () => {
  it("resolves an explicit path", () => {
    const file = tmpFile(scenarioJson([]));
    expect(resolveScenarioPath(file)).toBe(path.resolve(file));
  });

  it("resolves a bare name against data/scenarios, with or without the extension", () => {
    // Shipped with the repo; both spellings must land on the same file.
    expect(resolveScenarioPath("dispatch-regression")).toBe(
      resolveScenarioPath("dispatch-regression.json")
    );
  });

  it("throws when nothing matches", () => {
    expect(() => resolveScenarioPath("no-such-scenario")).toThrow("Scenario not found");
  });
});

describe("scenario CLI", () => {
  it("exits 0 and prints a summary when the assertions hold", async () => {
    const file = tmpFile(scenarioJson([{ type: "no_stranded_vehicles", idleSeconds: 120 }]));
    const { lines, out } = capture();

    const code = await main([file, "--network", FIXTURE_PATH, "--vehicles", "1"], out);

    expect(code).toBe(EXIT_PASS);
    const text = lines.join("\n");
    expect(text).toContain("Scenario: cli-test");
    expect(text).toContain("PASS no vehicle idle for more than 120s");
    expect(text).toContain("PASSED (1 assertions)");
  });

  it("exits 1 and reports the failing assertion", async () => {
    const file = tmpFile(scenarioJson([{ type: "fleet_avg_speed", atLeastKph: 500 }]));
    const { lines, out } = capture();

    const code = await main([file, "--network", FIXTURE_PATH, "--vehicles", "1"], out);

    expect(code).toBe(EXIT_ASSERTION_FAILURE);
    const text = lines.join("\n");
    expect(text).toContain("FAIL fleet average speed >= 500 km/h");
    expect(text).toContain("FAILED (1/1 assertions");
  });

  it("writes the JSON report to a file and to stdout when asked", async () => {
    const file = tmpFile(scenarioJson([]));
    const reportPath = tmpPath();
    const { lines, out } = capture();

    const code = await main(
      [file, "--network", FIXTURE_PATH, "--vehicles", "1", "--json", "--report", reportPath],
      out
    );

    expect(code).toBe(EXIT_PASS);
    const onDisk = JSON.parse(fs.readFileSync(reportPath, "utf-8")) as ScenarioRunReport;
    expect(onDisk.scenario.name).toBe("cli-test");
    expect(onDisk.passed).toBe(true);
    // --json means the printed output IS the report.
    expect(JSON.parse(lines.join("\n")).scenario.name).toBe("cli-test");
  });

  it("warns on stderr about scenario variables, which do nothing", async () => {
    const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const file = tmpFile(
      JSON.stringify({ ...JSON.parse(scenarioJson([])), variables: { fleetSize: 10 } })
    );
    const { lines, out } = capture();

    const code = await main([file, "--network", FIXTURE_PATH, "--vehicles", "1", "--json"], out);

    expect(code).toBe(EXIT_PASS);
    expect(stderr).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^Warning: variables have no effect/)
    );
    // The report on stdout stays parseable.
    expect(JSON.parse(lines.join("\n")).scenario.name).toBe("cli-test");
    stderr.mockRestore();
  });

  it("says so when a scenario has no assertions", async () => {
    const file = tmpFile(scenarioJson([]));
    const { lines, out } = capture();

    await main([file, "--network", FIXTURE_PATH, "--vehicles", "1"], out);
    expect(lines.join("\n")).toContain("No assertions in this scenario");
  });

  it("exits 2 on a bad invocation, a missing scenario, an invalid one, or a missing network", async () => {
    const { lines, out } = capture();

    expect(await main([], out)).toBe(EXIT_USAGE);
    expect(lines.join("\n")).toContain("Usage");

    expect(await main(["definitely-not-a-scenario"], out)).toBe(EXIT_USAGE);

    const notJson = tmpFile("{ not json");
    expect(await main([notJson], out)).toBe(EXIT_USAGE);

    const wrongShape = tmpFile(JSON.stringify({ name: "no-duration", events: [] }));
    expect(await main([wrongShape], out)).toBe(EXIT_USAGE);

    const valid = tmpFile(scenarioJson([]));
    expect(await main([valid, "--network", "/nope/network.geojson"], out)).toBe(EXIT_USAGE);
    expect(lines.join("\n")).toContain("Road network not found");
  });

  it("exits 2 when the run itself cannot start", async () => {
    const file = tmpFile(scenarioJson([]));
    const { lines, out } = capture();

    const code = await main([file, "--network", FIXTURE_PATH, "--step-ms", "0"], out);

    expect(code).toBe(EXIT_USAGE);
    expect(lines.join("\n")).toContain("Scenario run failed");
  });
});

/** Runs the CLI on the fixture network with one vehicle and returns what it left behind. */
async function runCli(scenario: string, ...args: string[]) {
  const file = tmpFile(scenario);
  const reportPath = tmpPath();
  const { lines, out } = capture();
  const code = await main(
    [file, "--network", FIXTURE_PATH, "--vehicles", "1", "--report", reportPath, ...args],
    out
  );
  const report = fs.existsSync(reportPath)
    ? (JSON.parse(fs.readFileSync(reportPath, "utf-8")) as ScenarioCliReport)
    : undefined;
  return { code, report, text: lines.join("\n") };
}

const PASSING = scenarioJson([{ type: "no_stranded_vehicles", idleSeconds: 120 }]);
const FAILING = scenarioJson([{ type: "fleet_avg_speed", atLeastKph: 500 }]);

describe("scenario CLI grading and reports", () => {
  it("prints the usage and exits 0 for --help", async () => {
    const { lines, out } = capture();
    expect(await main(["--help"], out)).toBe(EXIT_PASS);
    expect(lines.join("\n")).toContain("--require-assertions");
  });

  it("does not report an ungraded run as a pass, and can be told to fail it", async () => {
    const loose = await runCli(scenarioJson([]));
    expect(loose.code).toBe(EXIT_PASS);
    expect(loose.report?.verdict).toBe("ungraded");
    expect(loose.text).not.toContain("PASSED");

    const strict = await runCli(scenarioJson([]), "--require-assertions");
    expect(strict.code).toBe(EXIT_ASSERTION_FAILURE);
    expect(strict.report?.verdict).toBe("failed");
  });

  it("writes the JUnit and Markdown reports, creating their directory", async () => {
    const dir = tmpPath("");
    const junit = path.join(dir, "deep", "junit.xml");
    const markdown = path.join(dir, "summary.md");
    try {
      await runCli(FAILING, "--junit", junit, "--markdown", markdown);
      expect(fs.readFileSync(junit, "utf-8")).toContain('failures="1"');
      expect(fs.readFileSync(markdown, "utf-8")).toContain("FAILED (1/1 assertions");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a scenario written for another map unless told to snap it", async () => {
    const offMap = JSON.stringify({
      name: "elsewhere",
      duration: 5,
      events: [
        {
          at: 1,
          action: {
            type: "create_incident",
            incidentType: "accident",
            duration: 10,
            position: { lat: 45.6, lng: -73.57 },
          },
        },
      ],
    });
    const refused = await runCli(offMap);
    expect(refused.code).toBe(EXIT_USAGE);
    expect(refused.text).toContain("1 of 1 scenario positions are outside the map");
    expect((await runCli(offMap, "--allow-off-map")).code).toBe(EXIT_PASS);
  });

  it("falls back to the bundled demo map when the library has no active map", async () => {
    const mapsDir = config.mapsDir;
    (config as { mapsDir: string }).mapsDir = path.join(os.tmpdir(), "no-such-map-library");
    try {
      const { lines, out } = capture();
      expect(await main([tmpFile(PASSING), "--max-seconds", "1"], out)).toBe(EXIT_PASS);
      expect(lines.join("\n")).toContain("Map: bundled demo map");
    } finally {
      (config as { mapsDir: string }).mapsDir = mapsDir;
    }
  });
});

describe("scenario CLI recording", () => {
  it("keeps a replayable recording of a failed run", async () => {
    const recording = tmpPath(".ndjson");
    const { report } = await runCli(FAILING, "--record-on-failure", recording);

    expect(report?.recording).toBe(recording);
    expect(fs.existsSync(`${recording}.partial`)).toBe(false);
    const replay = new ReplayManager();
    const header = await replay.loadRecording(recording);
    expect(header).toMatchObject({ generated: true, stepMs: 1000, seed: 1, vehicleCount: 1 });
    const types = fs
      .readFileSync(recording, "utf-8")
      .trim()
      .split("\n")
      .slice(1)
      .map((line) => JSON.parse(line).type);
    expect(types).toContain("vehicle");
    expect(types).toContain("direction");
  });

  it("leaves nothing behind when the run passes, unless asked to always record", async () => {
    const recording = tmpPath(".ndjson");
    await runCli(PASSING, "--record-on-failure", recording);
    expect(fs.existsSync(recording)).toBe(false);
    expect(fs.existsSync(`${recording}.partial`)).toBe(false);

    await runCli(PASSING, "--record", recording);
    expect(fs.existsSync(recording)).toBe(true);
  });

  it("does not change the run it records", async () => {
    const plain = await runCli(PASSING);
    const recorded = await runCli(PASSING, "--record", tmpPath(".ndjson"));
    expect(recorded.report?.metrics).toEqual(plain.report?.metrics);
  });
});

describe("scenario CLI telemetry", () => {
  interface Push {
    vehicles: { id: string; timestamp: number; latitude: number }[];
  }

  /** A stand-in adapter that records every push and answers with `respond`'s status and body. */
  async function withAdapter(
    respond: (n: number, authorization?: string) => [number, object],
    test: (url: string, pushes: Push[]) => Promise<void>
  ) {
    const pushes: Push[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        pushes.push(JSON.parse(body) as Push);
        const [status, payload] = respond(pushes.length, req.headers.authorization);
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await test(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, pushes);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it("pushes every step with simulated fix times, without changing the run", async () => {
    const plain = await runCli(PASSING);
    await withAdapter(
      () => [200, { status: "success" }],
      async (url, pushes) => {
        const { code, report } = await runCli(PASSING, "--adapter", url, "--pace", "0");
        expect(code).toBe(EXIT_PASS);
        // The starting positions, then one push per simulated second.
        expect(pushes).toHaveLength(11);
        expect(report?.telemetry).toEqual({ url, pushes: 11, failedPushes: 0, samples: 11 });
        const times = pushes.slice(1).map((push) => push.vehicles[0].timestamp);
        expect(times[9] - times[0]).toBe(9000);
        expect(report?.metrics).toEqual(plain.report?.metrics);
      }
    );
  });

  it("paces the run against the wall clock", async () => {
    const started = Date.now();
    const { report } = await runCli(PASSING, "--pace", "20");
    // 10 simulated seconds at 20x is half a second.
    expect(Date.now() - started).toBeGreaterThanOrEqual(490);
    expect(report?.telemetry).toBeUndefined();
  });

  it("fails the run when the adapter stops taking telemetry", async () => {
    await withAdapter(
      (n) => (n < 5 ? [200, { status: "success" }] : [200, { status: "partial" }]),
      async (url) => {
        const { code, report } = await runCli(PASSING, "--adapter", url, "--pace", "0");
        expect(code).toBe(EXIT_ASSERTION_FAILURE);
        expect(report?.failures[0]).toContain("7 of 11 telemetry pushes failed");
      }
    );
  });

  it("exits 2 when the adapter never accepted anything", async () => {
    await withAdapter(
      () => [400, { error: "no" }],
      async (url) => {
        const { code, text } = await runCli(PASSING, "--adapter", url, "--pace", "0");
        expect(code).toBe(EXIT_USAGE);
        expect(text).toContain("did not accept telemetry");
      }
    );
  });

  it("sends the adapter's API token, and keeps it out of the report", async () => {
    const previous = config.adapterApiToken;
    (config as { adapterApiToken: string }).adapterApiToken = "s3cret-token";
    try {
      await withAdapter(
        (_n, authorization) => [authorization === "Bearer s3cret-token" ? 200 : 401, {}],
        async (url) => {
          const { code, report, text } = await runCli(PASSING, "--adapter", url, "--pace", "0");
          expect(code).toBe(EXIT_PASS);
          expect(text + JSON.stringify(report)).not.toContain("s3cret-token");
        }
      );
    } finally {
      (config as { adapterApiToken: string }).adapterApiToken = previous;
    }
  });

  it("sends what a faulty device reports, and the truth for the others", async () => {
    const scenario = JSON.stringify({
      name: "faulty",
      duration: 5,
      events: [
        {
          at: 0,
          action: {
            type: "add_condition",
            condition: {
              target: { vehicleIds: ["0"] },
              faults: { signal: { lossProbability: 1, storeAndForward: false } },
            },
          },
        },
      ],
    });
    await withAdapter(
      () => [200, { status: "success" }],
      async (url, pushes) => {
        await runCli(scenario, "--adapter", url, "--pace", "0", "--vehicles", "2");
        expect(pushes[0].vehicles.map((v) => v.id).sort()).toEqual(["0", "1"]);
        // The last step completes the scenario, which lifts its conditions.
        for (const push of pushes.slice(1, -1)) {
          expect(push.vehicles.map((v) => v.id)).toEqual(["1"]);
        }
        expect(
          pushes
            .at(-1)
            ?.vehicles.map((v) => v.id)
            .sort()
        ).toEqual(["0", "1"]);
        expect(Math.abs(pushes[1].vehicles[0].timestamp - Date.now())).toBeLessThan(60_000);
      }
    );
  });
});
