import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The package as a stranger gets it: packed, installed into an empty project
// outside the repo, and run from there.

const PACKAGE_DIR = path.resolve(__dirname, "..");
let project: string;

beforeAll(() => {
  project = realpathSync(mkdtempSync(path.join(os.tmpdir(), "moveet-cli-")));
  // npm sets npm_config_* for its own scripts; they would redirect the nested npm.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toLowerCase().startsWith("npm_"))
  );
  const npm = (args: string[], cwd: string) =>
    execFileSync("npm", args, { cwd, env, stdio: "pipe" });
  npm(["pack", "--pack-destination", project], PACKAGE_DIR);
  const tarball = readdirSync(project).find((f) => f.endsWith(".tgz"))!;
  writeFileSync(path.join(project, "package.json"), '{ "private": true }');
  npm(["install", "--offline", "--no-audit", "--no-fund", `./${tarball}`], project);
}, 120_000);

afterAll(() => {
  if (project) rmSync(project, { recursive: true, force: true });
});

function moveet(...args: string[]) {
  const { LOG_LEVEL: _ignored, ...env } = process.env;
  return spawnSync(path.join(project, "node_modules", ".bin", "moveet"), args, {
    cwd: project,
    env,
    encoding: "utf8",
  });
}

function writeScenario(name: string, assertions: object[]) {
  writeFileSync(
    path.join(project, name),
    JSON.stringify({ name: "packed", duration: 20, events: [], assertions })
  );
}

describe("the packed CLI", () => {
  it("installs no dependencies", () => {
    const installed = readdirSync(path.join(project, "node_modules")).filter((f) => f[0] !== ".");
    expect(installed).toEqual(["@moveet"]);
  });

  it("ships the compiled pathfinding kernel next to the worker that loads it", () => {
    const workers = path.join(project, "node_modules", "@moveet", "cli", "dist", "workers");
    expect(readdirSync(workers).sort()).toEqual([
      "graph-build-worker.cjs",
      "pathfinding-kernel.wasm",
      "pathfinding-worker.cjs",
    ]);
  });

  it("runs on the bundled map and prints nothing but the JSON report with --json", () => {
    writeScenario("ok.json", [{ type: "fleet_avg_speed", atLeastKph: 0 }]);
    // Another project's .env must not reach the simulator.
    writeFileSync(path.join(project, ".env"), "PORT=not-a-port\n");

    const { status, stdout, stderr } = moveet("run", "ok.json", "--vehicles", "3", "--json");

    expect(stderr).toBe("");
    expect(status).toBe(0);
    const report = JSON.parse(stdout);
    expect(report).toMatchObject({ verdict: "passed", map: "bundled demo map" });
    // Vehicles only move when the packed worker threads answer route requests.
    expect(report.metrics.vehicles.totalDistanceKm).toBeGreaterThan(0);
  }, 60_000);

  it("exits 1 and writes every report when an assertion fails", () => {
    writeScenario("bad.json", [{ type: "fleet_avg_speed", atLeastKph: 500 }]);
    const { status } = moveet(
      ...["run", "bad.json", "--vehicles", "3", "--junit", "out/junit.xml"],
      ...["--markdown", "out/summary.md", "--record-on-failure", "out/run.ndjson"]
    );
    expect(status).toBe(1);
    expect(readdirSync(path.join(project, "out")).sort()).toEqual([
      "junit.xml",
      "run.ndjson",
      "summary.md",
    ]);
  }, 60_000);

  it("finds the shipped scenario by name", () => {
    const { status, stdout } = moveet(
      ...["run", "dispatch-regression", "--vehicles", "5", "--max-seconds", "10"]
    );
    expect(stdout).toContain("Scenario: Dispatch Regression");
    // Ten seconds is too short for the jobs to finish.
    expect(status).toBe(1);
  }, 60_000);

  it("compares dispatch strategies on the shipped scenario", () => {
    const { status, stdout } = moveet(
      ...["benchmark", "delivery-day", "--strategies", "nearest,insertion"],
      ...["--max-seconds", "300", "--json"]
    );
    expect(status).toBe(0);
    const { results } = JSON.parse(stdout);
    expect(results.map((r: { strategy: string }) => r.strategy)).toEqual(["nearest", "insertion"]);
    // Vans only drive to their jobs when the packed worker threads answer.
    expect(results[0].distanceKm).toBeGreaterThan(0);
  }, 60_000);

  it("exits 2 on a bad command and reports its version", () => {
    expect(moveet("nope").status).toBe(2);
    const { version } = JSON.parse(readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8"));
    expect(moveet("--version").stdout.trim()).toBe(version);
  });
});
