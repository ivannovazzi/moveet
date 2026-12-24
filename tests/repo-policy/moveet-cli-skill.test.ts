import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  scenarioActionSchema,
  scenarioAssertionSchema,
  scenarioSchema,
} from "../../apps/simulator/src/modules/scenario/types";

// ─── Repo-policy: the moveet-cli skill describes the CLI that exists ─
//
// An agent does what the skill says, so an option that was renamed or a scenario
// that is no longer shipped has to fail here rather than in someone's project.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf-8");

const SKILL_DIR = ".claude/skills/moveet-cli";
const main = read(`${SKILL_DIR}/SKILL.md`);
const references = readdirSync(join(repoRoot, SKILL_DIR, "references"));
const skill = [main, ...references.map((name) => read(`${SKILL_DIR}/references/${name}`))].join(
  "\n"
);

const all = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);
const unknown = (found: string[], known: Iterable<string>) => {
  const names = new Set(known);
  return [...new Set(found)].filter((name) => !names.has(name));
};

const OPTION = /(?<![\w-])(--[a-z][a-z-]*)/g;
const source = (name: string) => read(`apps/simulator/src/headless/${name}.ts`);
const parsed = (name: string) => all(source(name), /"(--[a-z-]+)"/g);
const dispatchOptions = parsed("dispatchArgs");
const options: Record<string, string[]> = {
  run: [...parsed("scenario-cli"), ...dispatchOptions],
  benchmark: [...parsed("benchmark-cli"), ...dispatchOptions],
  prepare: all(
    read("apps/network/src/cli.ts").split('.command("prepare')[1].split(".command(")[0],
    /\.option\("(?:-\w, )?(--[a-z-]+)/g
  ),
};
/** Options of npm and docker the skill uses. */
const FOREIGN = ["--workspace", "--pack-destination", "--target", "--rm", "--entrypoint"];

const blocks = (language: string) =>
  all(skill, new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, "g"));
const commandLines = blocks("bash").flatMap((block) => block.replace(/\\\n/g, " ").split("\n"));
/** The calls of one subcommand, from its name on, however the CLI was started. */
const calls = (command: string) =>
  commandLines
    .map((line) => line.split("#")[0])
    .map((line) =>
      command === "run"
        ? line.replace(/^docker run .*?moveet-scenario (?!\/)/, "moveet run ")
        : line
    )
    .flatMap((line) =>
      all(line, new RegExp(`(?:moveet(?:\\.mjs)?|cli\\.ts) ${command} (.*)`, "g"))
    );

describe("repo policy: the moveet-cli skill", () => {
  it("has the frontmatter an agent finds it by", () => {
    const { name, description } = parse(main.split("---\n")[1]);
    expect(name).toBe("moveet-cli");
    expect(description).toMatch(/^Use when /);
    expect(description.length).toBeLessThanOrEqual(1024);
  });

  it("links only to files it has, and to all of them", () => {
    const linked = all(main, /\]\((references\/[^)]+)\)/g);
    expect([...new Set(linked)].sort()).toEqual(references.map((f) => `references/${f}`).sort());
  });

  it.each(["run", "benchmark", "prepare"])('gives "%s" only options it takes', (command) => {
    const lines = calls(command);
    expect(lines.length).toBeGreaterThan(0);
    expect(unknown(all(lines.join("\n"), OPTION), options[command])).toEqual([]);
  });

  it("names no option that nothing takes", () => {
    expect(unknown(all(skill, OPTION), [...Object.values(options).flat(), ...FOREIGN])).toEqual([]);
  });

  it("names only subcommands the CLI has", () => {
    const code = [...blocks("bash"), ...all(skill, /(?<!`)`([^`\n]+)`(?!`)/g)].join("\n");
    const known = all(read("packages/cli/bin/moveet.mjs"), /case "([a-z]+)"/g);
    const used = all(code, /(?:^|\s)(?:npx )?moveet(?:\.mjs)? ([a-z]+)/gm);
    expect(used).toEqual(expect.arrayContaining(["run", "benchmark"]));
    expect(unknown(used, known)).toEqual([]);
  });

  it("names the bundled scenarios, and no others", () => {
    const list = read("packages/cli/build.mjs").match(/SCENARIOS = \[(.*?)\]/)?.[1] ?? "";
    const bundled = all(list, /"([^"]+)"/g);
    expect(bundled.length).toBeGreaterThan(0);
    const named = [...calls("run"), ...calls("benchmark")]
      .map((args) => args.split(/\s/)[0])
      .filter((name) => !name.endsWith(".json"));
    expect(unknown(named, bundled)).toEqual([]);
    for (const name of bundled) expect(main).toContain(`\`${name}\``);
  });

  it("names only inputs the action has", () => {
    const { inputs } = parse(read("action.yml"));
    const [workflow] = blocks("yaml").map((block) => parse(block));
    const step = workflow.jobs.fleet.steps.find((s: { uses: string }) =>
      s.uses.startsWith("ivannovazzi/moveet@")
    );
    const listed = all(main.match(/More inputs: (.*)/)?.[1].split(". ")[0] ?? "", /`([a-z-]+)`/g);
    expect(listed.length).toBeGreaterThan(0);
    expect(unknown([...Object.keys(step.with), ...listed], Object.keys(inputs))).toEqual([]);
  });

  it("names only report fields and environment variables that exist", () => {
    const report = ["ScenarioRunner", "reporters", "benchmark", "TelemetryPusher"]
      .map(source)
      .concat(read("apps/simulator/src/modules/scenario/assertions.ts"))
      .join("\n");
    const fields = all(skill, /`((?:metrics|routing|telemetry|dispatch)\.[\w.]+)`/g);
    expect(fields.length).toBeGreaterThan(5);
    const names = fields.flatMap((field) => field.split("."));
    expect(names.filter((name) => !new RegExp(`\\b${name}\\b`).test(report))).toEqual([]);

    const config = read("apps/simulator/src/utils/config.ts");
    const variables = all(skill, /\b([A-Z]+(?:_[A-Z]+)*_TOKEN)\b/g);
    expect(variables.length).toBeGreaterThan(0);
    expect(variables.filter((name) => !config.includes(`${name}:`))).toEqual([]);
  });

  it("has examples the scenario format accepts whole, covering all of it", () => {
    const json = blocks("json").map((block) => JSON.parse(block));
    const scenario = json.find((value) => value.events);
    // toMatchObject: a misspelt field is dropped by the schema, not refused.
    expect(scenarioSchema.parse(scenario)).toMatchObject(scenario);

    const [actions, assertions] = json.filter(Array.isArray);
    for (const [examples, schema] of [
      [actions, scenarioActionSchema],
      [assertions, scenarioAssertionSchema],
    ] as const) {
      for (const example of examples) expect(schema.parse(example)).toMatchObject(example);
      const types = schema.options.map((option) => option.shape.type.value);
      expect(examples.map((e: { type: string }) => e.type).sort()).toEqual([...types].sort());
    }
  });

  it("never suggests a package from the registry", () => {
    expect(skill).toContain("not on npm");
    expect(skill).not.toMatch(/npx (?:-y|--yes|@moveet)|npm (?:install|i) (?:-\w+ )*@?moveet/);
  });

  it("is the only tracked thing under .claude", () => {
    const ignored = (path: string) =>
      spawnSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: repoRoot }).status === 0;
    expect(ignored(`${SKILL_DIR}/SKILL.md`)).toBe(false);
    for (const path of [
      "settings.json",
      "settings.local.json",
      "worktrees/a/README.md",
      "skills/other/SKILL.md",
    ]) {
      expect(ignored(`.claude/${path}`), path).toBe(true);
    }
    const tracked = execFileSync("git", ["ls-files", ".claude"], {
      cwd: repoRoot,
      encoding: "utf-8",
    });
    expect(tracked.split("\n").filter((f) => f && !f.startsWith(`${SKILL_DIR}/`))).toEqual([]);
    expect(existsSync(join(repoRoot, SKILL_DIR, "SKILL.md"))).toBe(true);
  });
});
