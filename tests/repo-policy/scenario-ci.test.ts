import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// ─── Repo-policy: what a release and an outside user depend on ──────
//
// Nothing else fails when these drift: a release workflow that no longer waits
// for CI still releases, and an action whose inputs no longer reach the CLI still runs.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf-8");

describe("repo policy: releases wait for CI", () => {
  const ci = parse(read(".github/workflows/ci.yml"));
  const release = parse(read(".github/workflows/release.yml"));

  it("release.yml is triggered by the CI workflow finishing, never by a push", () => {
    expect(Object.keys(release.on)).toEqual(["workflow_run"]);
    expect(release.on.workflow_run.workflows).toEqual([ci.name]);
  });

  it("only a successful run of a push to main releases", () => {
    const { if: condition } = release.jobs["release-please"];
    expect(condition).toContain("workflow_run.conclusion == 'success'");
    expect(condition).toContain("workflow_run.event == 'push'");
    for (const [name, job] of Object.entries<{ needs?: string | string[] }>(release.jobs)) {
      if (name !== "release-please") expect(job.needs).toContain("release-please");
    }
  });

  it("CI builds every image a release publishes, without pushing", () => {
    const released = release.jobs["docker-build"].strategy.matrix.include
      .map((entry: { target?: string }) => entry.target)
      .filter(Boolean);
    const job = ci.jobs["docker-build"];
    expect(job.strategy.matrix.target).toEqual(expect.arrayContaining(released));
    const build = job.steps.find((s: { uses?: string }) => s.uses?.includes("build-push-action"));
    expect(build.with.push).toBe(false);
  });

  it("CI runs both commands of the scenario image", () => {
    const step = ci.jobs["docker-build"].steps.find((s: { name?: string }) =>
      s.name?.includes("scenario image")
    );
    expect(step.run).toMatch(/moveet-scenario:ci dispatch-regression /);
    expect(step.run).toMatch(/moveet-scenario:ci \/opt\/moveet\/bin\/moveet\.mjs benchmark /);
  });

  it("CI gates on a scenario run through this repo's own action", () => {
    const uses = ci.jobs["scenario-gate"].steps.map((s: { uses?: string }) => s.uses);
    expect(uses).toContain("./");
  });
});

describe("repo policy: the scenario action", () => {
  const action = parse(read("action.yml"));
  const steps: { run?: string; env?: Record<string, string> }[] = action.runs.steps;

  it("passes every input to the CLI", () => {
    const env = Object.values(steps.find((s) => s.env)?.env ?? {}).join(" ");
    for (const input of Object.keys(action.inputs)) expect(env).toContain(`inputs.${input} `);
  });

  it("never splices an input into a shell script", () => {
    for (const { run } of steps) expect(run ?? "").not.toContain("${{");
  });
});

describe("repo policy: published packages", () => {
  it("every workspace except the CLI and the simulator is private", () => {
    const publishable = ["apps", "packages"]
      .flatMap((group) => readdirSync(join(repoRoot, group)).map((name) => `${group}/${name}`))
      .filter((dir) => existsSync(join(repoRoot, dir, "package.json")))
      .filter((dir) => !JSON.parse(read(`${dir}/package.json`)).private);
    // apps/simulator and apps/adapter have never carried the flag.
    expect(publishable.sort()).toEqual(["apps/adapter", "apps/simulator", "packages/cli"]);
  });

  it("the default image is still the ui target", () => {
    const stages = [...read("Dockerfile").matchAll(/^FROM \S+ AS (\S+)/gm)].map((m) => m[1]);
    expect(stages.at(-1)).toBe("ui");
    expect(stages).toContain("scenario");
  });
});
