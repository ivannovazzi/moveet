import fs from "fs";
import path from "path";
import type { ScenarioFile } from "@moveet/shared-types";
import type { z } from "zod";
import { scenarioSchema, type Scenario } from "./types";
import { scenarioWarnings } from "./warnings";

/**
 * What a new file may be called: letters, digits, spaces and `. _ -`, starting
 * with a letter or digit and ending with one of those too. Everything a path
 * could be built from is outside the set.
 */
const SAVE_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9 ._-]{0,98}[A-Za-z0-9_-])?$/;

const EXTENSION = ".json";

/** A library request that cannot be met, with the HTTP status that says why. */
export class ScenarioLibraryError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422 | 500,
    message: string
  ) {
    super(message);
    this.name = "ScenarioLibraryError";
  }
}

/** Schema issues as `path: message` lines. */
export function describeIssues(error: z.ZodError): string[] {
  return error.issues.map(({ path: at, message }) =>
    at.length > 0 ? `${at.join(".")}: ${message}` : message
  );
}

/** The folder of scenario files the UI lists, loads and saves. */
export class ScenarioLibrary {
  constructor(private readonly dir: string) {}

  /** Every `.json` file, with what it holds or why it cannot be used. */
  list(): ScenarioFile[] {
    if (!fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((fileName) => fileName.endsWith(EXTENSION) && !fileName.startsWith("."))
      .map((fileName) => this.describe(fileName));
  }

  /**
   * The parsed JSON of one file. It is not checked against the scenario schema,
   * so that a file with a mistake in it can still be opened and repaired.
   */
  read(fileName: string): unknown {
    const filePath = this.existingPath(fileName);
    if (!fs.existsSync(filePath)) {
      throw new ScenarioLibraryError(404, `Scenario file not found: ${fileName}`);
    }
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf-8"));
    } catch {
      throw new ScenarioLibraryError(422, `${fileName} is not valid JSON`);
    }
  }

  /**
   * Writes a scenario under `name` (with or without `.json`). An existing file
   * is only replaced with `overwrite`, and then in one step, so a failed write
   * never leaves half a scenario behind.
   */
  save(name: string, scenario: Scenario, options: { overwrite?: boolean } = {}): ScenarioFile {
    const base = name.endsWith(EXTENSION) ? name.slice(0, -EXTENSION.length) : name;
    if (!SAVE_NAME.test(base)) {
      throw new ScenarioLibraryError(
        400,
        "A file name may use letters, digits, spaces, dots, dashes and underscores (up to 100 " +
          "characters), and must start and end with a letter or digit"
      );
    }
    const fileName = `${base}${EXTENSION}`;
    const filePath = path.join(this.dir, fileName);
    const content = `${JSON.stringify(scenario, null, 2)}\n`;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      if (options.overwrite) {
        const temporary = path.join(this.dir, `.${fileName}.${process.pid}.tmp`);
        fs.writeFileSync(temporary, content);
        fs.renameSync(temporary, filePath);
      } else {
        // `wx` fails on an existing file, with no gap between check and write.
        fs.writeFileSync(filePath, content, { flag: "wx" });
      }
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "EEXIST") {
        throw new ScenarioLibraryError(409, `${fileName} already exists`);
      }
      if (code === "EACCES" || code === "EROFS" || code === "EPERM") {
        throw new ScenarioLibraryError(500, "The scenarios folder is not writable");
      }
      throw error;
    }
    return this.describe(fileName);
  }

  /** The path of a listed file. Refuses anything that is not a plain file name. */
  private existingPath(fileName: string): string {
    const plain =
      fileName === path.basename(fileName) &&
      fileName.endsWith(EXTENSION) &&
      !fileName.startsWith(".") &&
      !/[\\/\0]/.test(fileName);
    if (!plain) throw new ScenarioLibraryError(400, "Not a scenario file name");
    return path.join(this.dir, fileName);
  }

  private describe(fileName: string): ScenarioFile {
    const filePath = path.join(this.dir, fileName);
    const stat = fs.statSync(filePath);
    const file = { fileName, fileSize: stat.size, modifiedAt: stat.mtime.toISOString() };
    let json: unknown;
    try {
      json = JSON.parse(fs.readFileSync(filePath, "utf-8"));
    } catch {
      return { ...file, error: "Not valid JSON" };
    }
    const parsed = scenarioSchema.safeParse(json);
    if (!parsed.success) {
      const [first, ...rest] = describeIssues(parsed.error);
      return { ...file, error: rest.length > 0 ? `${first} (and ${rest.length} more)` : first };
    }
    const { name, description, duration, events, assertions } = parsed.data;
    return {
      ...file,
      name,
      description,
      duration,
      eventCount: events.length,
      assertionCount: assertions?.length ?? 0,
      warnings: scenarioWarnings(parsed.data),
    };
  }
}
