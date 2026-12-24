import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, it } from "vitest";

// Run from source it used to load, start nothing and exit 0.
it("starts when run from source, and says what it is missing", () => {
  const root = path.join(__dirname, "..", "..");
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/ws-gateway.ts"],
    { cwd: root, encoding: "utf8", env: { ...process.env, REDIS_URL: "", LOG_LEVEL: "info" } }
  );
  expect(status).toBe(1);
  expect(stdout + stderr).toContain("REDIS_URL is required");
}, 20_000);
