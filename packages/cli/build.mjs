/**
 * Builds the self-contained CLI into dist/: the bundled scenario runner, its
 * worker threads, the demo map, the scenarios that run on it, and the licences
 * of everything inlined. The package has no runtime dependencies.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..", "..");
const simulator = path.join(repo, "apps", "simulator");
const dist = path.join(here, "dist");

/** Shipped scenarios. The others in the repo need a larger map than the bundled one. */
const SCENARIOS = ["dispatch-regression", "delivery-day"];

rmSync(dist, { recursive: true, force: true });

/**
 * The CLI runs in other people's repositories, whose .env files are not meant
 * for it (a PORT or MAX_SPEED there would change or break a run).
 */
const ignoreDotenv = {
  name: "ignore-dotenv",
  setup({ onResolve, onLoad }) {
    onResolve({ filter: /^dotenv$/ }, () => ({ path: "dotenv", namespace: "stub" }));
    onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "export default { config() {} };",
    }));
  },
};

const { metafile } = await build({
  entryPoints: {
    cli: path.join(simulator, "src", "headless", "scenario-cli.ts"),
    benchmark: path.join(simulator, "src", "headless", "benchmark-cli.ts"),
  },
  outdir: dist,
  // What both share goes in a chunk next to them, where it finds the shipped files.
  splitting: true,
  absWorkingDir: repo,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  metafile: true,
  plugins: [ignoreDotenv],
  // Inlined CommonJS dependencies still `require` node builtins.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
});

execFileSync(
  process.execPath,
  [path.join(simulator, "scripts", "build-worker.mjs"), path.join(dist, "workers")],
  { stdio: "inherit" }
);
// Only the server builds maps and starts runs next to a live simulation.
for (const child of ["map-build-child.mjs", "scenario-run-child.mjs"]) {
  rmSync(path.join(dist, "workers", child), { force: true });
}

cpSync(path.join(simulator, "assets", "default-map"), path.join(dist, "assets", "default-map"), {
  recursive: true,
});
mkdirSync(path.join(dist, "data", "scenarios"), { recursive: true });
for (const name of SCENARIOS) {
  const file = path.join("data", "scenarios", `${name}.json`);
  cpSync(path.join(simulator, file), path.join(dist, file));
}

/** Directory of the npm package a bundled file came from, or null for our own source. */
function packageDir(input) {
  const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
  return match ? path.join(repo, match[1]) : null;
}

const packages = [...new Set(Object.keys(metafile.inputs).map(packageDir).filter(Boolean))].sort();
const licences = packages.map((dir) => {
  const { name, version, license } = JSON.parse(readFileSync(path.join(dir, "package.json")));
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  const text = file ? readFileSync(path.join(dir, file), "utf8").trim() : `Licence: ${license}`;
  return `${name} ${version}\n\n${text}`;
});
writeFileSync(
  path.join(dist, "LICENSES.txt"),
  [
    `Moveet\n\n${readFileSync(path.join(repo, "LICENSE"), "utf8").trim()}`,
    "assets/default-map\n\n© OpenStreetMap contributors, Open Database License (ODbL) 1.0\nhttps://www.openstreetmap.org/copyright",
    ...licences,
  ].join(`\n\n${"-".repeat(72)}\n\n`) + "\n"
);

if (!existsSync(path.join(dist, "workers", "pathfinding-worker.cjs"))) {
  throw new Error("The pathfinding worker was not bundled");
}
console.log(`Bundled packages/cli/dist (${packages.length} npm packages inlined)`);
