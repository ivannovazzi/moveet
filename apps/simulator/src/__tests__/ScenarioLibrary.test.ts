import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScenarioLibrary, ScenarioLibraryError } from "../modules/scenario/ScenarioLibrary";
import { scenarioSchema } from "../modules/scenario/types";

const scenario = (name = "Night shift") =>
  scenarioSchema.parse({
    name,
    description: "Two jobs",
    duration: 60,
    events: [{ at: 0, action: { type: "clear_incidents" } }],
    assertions: [{ type: "all_jobs_completed" }],
  });

describe("ScenarioLibrary", () => {
  let root: string;
  let dir: string;
  let library: ScenarioLibrary;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "scenario-library-"));
    dir = path.join(root, "scenarios");
    library = new ScenarioLibrary(dir);
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const statusOf = (act: () => unknown) => {
    try {
      act();
    } catch (error) {
      return error instanceof ScenarioLibraryError ? error.status : error;
    }
    return "ok";
  };

  it("lists nothing when the folder does not exist", () => {
    expect(library.list()).toEqual([]);
  });

  it("saves a scenario and describes it in the list", () => {
    const saved = library.save("night-shift", scenario());
    expect(saved).toMatchObject({
      fileName: "night-shift.json",
      name: "Night shift",
      description: "Two jobs",
      duration: 60,
      eventCount: 1,
      assertionCount: 1,
    });
    expect(library.list()).toEqual([saved]);
    expect(library.read("night-shift.json")).toMatchObject({ name: "Night shift" });
  });

  it("keeps a file it cannot use in the list, with the reason", () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "broken.json"), "{");
    fs.writeFileSync(path.join(dir, "invalid.json"), JSON.stringify({ name: "x", duration: -1 }));
    const files = Object.fromEntries(library.list().map((f) => [f.fileName, f]));
    expect(files["broken.json"].error).toBe("Not valid JSON");
    expect(files["invalid.json"].error).toContain("duration");
    expect(files["invalid.json"].eventCount).toBeUndefined();
  });

  it("never replaces a file unless asked to", () => {
    library.save("a", scenario("first"));
    expect(statusOf(() => library.save("a.json", scenario("second")))).toBe(409);
    expect(library.read("a.json")).toMatchObject({ name: "first" });

    library.save("a", scenario("second"), { overwrite: true });
    expect(library.read("a.json")).toMatchObject({ name: "second" });
    // Nothing left over from the write.
    expect(fs.readdirSync(dir)).toEqual(["a.json"]);
  });

  it.each([
    "../escape",
    "..\\escape",
    "a/b",
    "/etc/passwd",
    "..",
    ".hidden",
    "",
    " ",
    "nul\0byte",
    "a".repeat(101),
    "trailing.",
    "new\nline",
  ])("refuses to save as %j", (name) => {
    expect(statusOf(() => library.save(name, scenario()))).toBe(400);
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([]);
    expect(fs.readdirSync(root).filter((f) => f !== "scenarios")).toEqual([]);
  });

  it.each(["../secret.json", "..\\secret.json", "sub/x.json", ".x.json", "notes.txt"])(
    "refuses to read %j",
    (name) => {
      fs.writeFileSync(path.join(root, "secret.json"), "{}");
      expect(statusOf(() => library.read(name))).toBe(400);
    }
  );

  it("tells a missing file from an unreadable one", () => {
    expect(statusOf(() => library.read("missing.json"))).toBe(404);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "broken.json"), "{");
    expect(statusOf(() => library.read("broken.json"))).toBe(422);
  });

  it("says so when the folder is read-only", () => {
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o555);
    try {
      expect(() => library.save("a", scenario())).toThrow(/not writable/);
    } finally {
      fs.chmodSync(dir, 0o755);
    }
  });
});
