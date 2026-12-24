/**
 * Builds the Blood pathfinding kernel, or checks that the committed one is
 * current.
 *
 *   node scripts/build-kernel.mjs           rebuild kernel/pathfinding.wasm
 *   node scripts/build-kernel.mjs --check   verify it, no toolchain needed
 *
 * The .wasm is committed so that neither contributors nor the Docker build need
 * the Blood toolchain. `kernel/kernel.json` records which sources and compiler it
 * came from; the check recomputes both hashes, so a source edit without a rebuild
 * (or a swapped binary) fails CI.
 *
 * Building needs the pinned compiler on PATH (or in ~/.blood/bin) and wasm-ld
 * (LLVM lld), found on PATH or through BLOOD_WASM_LD.
 */

import { execFileSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

/** Blood is pre-alpha and changes between releases: only this one is accepted. */
const BLOOD_VERSION = "0.0.19";

const kernelDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "kernel");
const wasmPath = path.join(kernelDir, "pathfinding.wasm");
const manifestPath = path.join(kernelDir, "kernel.json");

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Hash of everything that goes into the binary (so not the Blood tests). */
function sourceHash() {
  const names = fs
    .readdirSync(kernelDir)
    .filter((name) => /^\w+\.blood$/.test(name) && !name.endsWith("_tests.blood"))
    .sort();
  // Line endings are normalised so a CRLF checkout hashes the same.
  const parts = names.map(
    (name) =>
      `${name}\n${fs.readFileSync(path.join(kernelDir, name), "utf8").replaceAll("\r\n", "\n")}`
  );
  return sha256(parts.join("\0"));
}

function check() {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const problems = [];
  if (manifest.blood !== BLOOD_VERSION) {
    problems.push(`built with Blood ${manifest.blood}, expected ${BLOOD_VERSION}`);
  }
  if (manifest.sourceSha256 !== sourceHash()) {
    problems.push("kernel/*.blood changed since pathfinding.wasm was built");
  }
  if (manifest.wasmSha256 !== sha256(fs.readFileSync(wasmPath))) {
    problems.push("pathfinding.wasm is not the binary kernel.json describes");
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`kernel: ${problem}`);
    console.error("Run: npm run build:kernel -w @moveet/simulator");
    process.exit(1);
  }
  console.log(`kernel: pathfinding.wasm is current (Blood ${BLOOD_VERSION})`);
}

function build() {
  const env = {
    ...process.env,
    PATH: `${process.env.PATH}${path.delimiter}${path.join(os.homedir(), ".blood", "bin")}`,
  };
  const run = (command, args) =>
    execFileSync(command, args, { cwd: kernelDir, env, encoding: "utf8" }).trim();

  const version = run("blood", ["--version"]);
  if (version.split(" ")[1] !== BLOOD_VERSION) {
    throw new Error(`Blood ${BLOOD_VERSION} is required, found: ${version}`);
  }
  env.BLOOD_WASM_LD ??= run("sh", ["-c", "command -v wasm-ld"]);

  run("blood", ["check"]);
  run("blood", ["test"]);
  run("blood", [
    ...["build", "pathfinding.root", "--release", "--target", "wasm32-unknown-unknown"],
    ...["--emit", "cdylib", "-o", "pathfinding.wasm"],
  ]);
  fs.chmodSync(wasmPath, 0o644);
  const manifest = {
    blood: BLOOD_VERSION,
    linker: run(env.BLOOD_WASM_LD, ["--version"]),
    sourceSha256: sourceHash(),
    wasmSha256: sha256(fs.readFileSync(wasmPath)),
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`kernel: built ${path.relative(process.cwd(), wasmPath)}`);
}

if (process.argv.includes("--check")) check();
else build();
