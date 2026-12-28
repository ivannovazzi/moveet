/**
 * Map benchmark: the real UI build, in a real browser, fed a synthetic fleet
 * through the simulator's real WebSocket setup.
 *
 *   npm run bench:map -- --counts 1000,5000,10000,50000 --views city,street
 *
 * Options
 *   --counts    fleet sizes                                   (1000,5000,10000,50000)
 *   --views     city: the whole fleet on screen as sprites
 *               street: the same fleet on a small, pitched map as 3D meshes   (city)
 *   --seconds   measured time per case, after a settle period (10)
 *   --interval  fleet update interval in ms; 500 is the simulator default (500)
 *   --density   off | auto: "off" presses the Density key away when it engages (off)
 *   --heatmap   off | on: "on" switches the Heatmap key on                    (off)
 *   --speed     how fast the simulated clock runs, for what goes by it         (1)
 *   --throttle  CPU slowdown factor applied in the browser; 4 is a rough stand-in
 *               for an ordinary laptop when this runs on a workstation      (1)
 *   --dist      benchmark this prebuilt UI (built with VITE_API_URL and VITE_WS_URL
 *               pointing at --port) instead of building the working tree
 *   --port      port for the synthetic simulator              (5620)
 *   --shots     directory to write a screenshot per case to
 *   --json      print one JSON line per case instead of a table
 *
 * Frame rate is the main-thread *commit* cadence from a DevTools trace. An
 * in-page requestAnimationFrame counter is not used: it keeps counting while
 * frames are dropped further down the pipeline. `mapFps` counts only frames in
 * which the map canvas issued draw calls, since any CSS animation commits too.
 * The trace itself costs a few percent, equally in every run.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { loadavg, tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";
import type {
  ClockState,
  TrafficLevel,
  TrafficRoad,
  TrafficSnapshot,
} from "../../packages/shared-types/src";
import { setupWebSocket } from "../../apps/simulator/src/setup/websocket";
import { Chrome, sleep, type TraceEvent } from "./chrome.mts";
import { SyntheticFleet } from "./synthetic-fleet.mts";

const ROOT = resolve(import.meta.dirname, "../..");
const { values: args } = parseArgs({
  options: {
    counts: { type: "string", default: "1000,5000,10000,50000" },
    views: { type: "string", default: "city" },
    seconds: { type: "string", default: "10" },
    interval: { type: "string", default: "500" },
    density: { type: "string", default: "off" },
    heatmap: { type: "string", default: "off" },
    speed: { type: "string", default: "1" },
    throttle: { type: "string", default: "1" },
    dist: { type: "string" },
    port: { type: "string", default: "5620" },
    shots: { type: "string" },
    json: { type: "boolean", default: false },
  },
});
const port = Number(args.port);
const interval = Number(args.interval);

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const started = Date.now();
function clock(): ClockState {
  const speedMultiplier = Number(args.speed);
  const timeline = started + (Date.now() - started) * speedMultiplier;
  const now = new Date(timeline);
  return {
    currentTime: now.toISOString(),
    speedMultiplier,
    hour: now.getHours(),
    timeOfDay: "midday",
    timeline,
  };
}

/** Endpoints the UI reads on boot that need more than an empty list. */
function apiResponse(path: string, fleet: SyntheticFleet): unknown {
  switch (path) {
    case "/network":
      return fleet.network();
    case "/vehicles":
      return fleet.snapshot();
    case "/roads":
      return fleet.roads();
    case "/fleets":
      return fleet.fleets;
    case "/status":
      return { interval, running: true, ready: true, clock: clock() };
    case "/options":
      return { minSpeed: 10, maxSpeed: 50, updateInterval: interval };
    case "/start-points":
      return { startPoints: [] };
    case "/traffic":
      return traffic(fleet);
    default:
      return EMPTY_LISTS.has(path) ? [] : undefined;
  }
}
const EMPTY_LISTS = new Set(
  "pois directions heatzones incidents jobs geofences conditions recordings scenarios"
    .split(" ")
    .map((name) => `/${name}`)
);

/** Every road coloured both ways, so that the traffic layers are part of what is measured. */
function traffic(fleet: SyntheticFleet): TrafficSnapshot {
  const { features } = fleet.network();
  return {
    seq: 1,
    ways: features.length,
    driveSide: "right",
    roads: features.flatMap(({ geometry }, way): TrafficRoad[] => {
      const end = geometry.coordinates.length - 1;
      return [
        [way, 0, end, (1 + (way % 4)) as TrafficLevel],
        [way, end, 0, 1],
      ];
    }),
  };
}

function startServer(fleet: SyntheticFleet, dist: string) {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const body = apiResponse(path, fleet);
    if (body !== undefined) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }
    const file = join(dist, normalize(path === "/" ? "/index.html" : path));
    if (!file.startsWith(dist) || !existsSync(file)) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"error":"not found"}');
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  const { wss, broadcaster } = setupWebSocket(server, {
    access: { allowedOrigins: [`http://127.0.0.1:${port}`] },
  });
  // One tick moves the whole fleet, exactly like the simulator's game loop.
  const timer = setInterval(() => {
    fleet.advance(interval);
    for (let i = 0; i < fleet.count; i++) broadcaster.queueVehicleUpdate(fleet.vehicle(i));
  }, interval);
  return new Promise<{ close: () => Promise<void> }>((ready) => {
    server.listen(port, "127.0.0.1", () =>
      ready({
        close: async () => {
          clearInterval(timer);
          broadcaster.stop();
          for (const client of wss.clients) client.terminate();
          await new Promise((done) => server.close(done));
        },
      })
    );
  });
}

interface CaseResult {
  view: string;
  vehicles: number;
  fps: number;
  /** Frames per second in which the map canvas was redrawn. */
  mapFps: number;
  frameP50Ms: number;
  frameP95Ms: number;
  frameMaxMs: number;
  /** Share of wall time the renderer main thread was busy, in percent. */
  mainBusyPct: number;
  /** Longest single main-thread task: what a click would have to wait for. */
  longestTaskMs: number;
  /** Mean requestAnimationFrame callback time per frame. */
  rafMsPerFrame: number;
  /** Time the GPU process spent on this page's commands, per frame. */
  gpuMsPerFrame: number;
  gcMsPerSec: number;
  heapMb: number;
  renderer: string;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function analyse(events: TraceEvent[], seconds: number) {
  // The page's renderer is the one that ran animation frames.
  const frames = events.filter((e) => e.name === "FireAnimationFrame" && e.ph === "X");
  const { pid, tid } = frames[0] ?? { pid: -1, tid: -1 };
  const main = events.filter((e) => e.pid === pid && e.tid === tid);
  const commits = main
    .filter((e) => e.name === "Commit" && e.ph === "X")
    .map((e) => e.ts)
    .sort((a, b) => a - b);
  const gaps = commits
    .slice(1)
    .map((ts, i) => (ts - commits[i]) / 1000)
    .sort((a, b) => a - b);
  const total = (match: (e: TraceEvent) => boolean) =>
    main.filter((e) => e.ph === "X" && match(e)).reduce((sum, e) => sum + (e.dur ?? 0), 0) / 1000;
  const span = commits.length > 1 ? (commits[commits.length - 1] - commits[0]) / 1e6 : seconds;
  return {
    fps: (commits.length - 1) / span,
    frameP50Ms: percentile(gaps, 0.5),
    frameP95Ms: percentile(gaps, 0.95),
    frameMaxMs: gaps[gaps.length - 1] ?? Number.NaN,
    mainBusyPct: (total((e) => e.name === "RunTask") / (seconds * 1000)) * 100,
    longestTaskMs: Math.max(
      0,
      ...main.filter((e) => e.name === "RunTask").map((e) => (e.dur ?? 0) / 1000)
    ),
    rafMsPerFrame: total((e) => e.name === "FireAnimationFrame") / Math.max(commits.length, 1),
    gpuMsPerFrame:
      events
        .filter((e) => e.name === "GPUTask" && e.ph === "X")
        .reduce((sum, e) => sum + (e.dur ?? 0), 0) /
      1000 /
      Math.max(commits.length, 1),
    gcMsPerSec: total((e) => e.name === "MinorGC" || e.name === "MajorGC") / seconds,
  };
}

/** Notes the frame time of every frame that draws to the map canvas. */
const COUNT_DRAWS = `(() => {
  const proto = WebGL2RenderingContext.prototype;
  let last = -1;
  window.__drawFrames = [];
  for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
    const draw = proto[name];
    proto[name] = function (...args) {
      const frame = document.timeline.currentTime;
      if (frame !== last) window.__drawFrames.push((last = frame));
      return draw.apply(this, args);
    };
  }
})()`;

const RENDERER = `(() => {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return "no WebGL2";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
})()`;

async function runCase(dist: string, view: string, vehicles: number): Promise<CaseResult> {
  const seconds = Number(args.seconds);
  const fleet = new SyntheticFleet(vehicles, view === "street" ? 650 : 9000);
  const server = await startServer(fleet, dist);
  const chrome = await Chrome.launch(1440, 900);
  try {
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT_DRAWS });
    await chrome.send("Page.navigate", { url: `http://127.0.0.1:${port}/` });
    await chrome.waitFor("document.querySelector('[data-ready] canvas')?.width > 300");
    const renderer = await chrome.evaluate<string>(RENDERER);
    await sleep(4000);
    if (view === "street") {
      // T leans the camera back, the same as the on-screen tilt key.
      await chrome.evaluate(
        `document.querySelector('canvas').closest('[tabindex="0"]').dispatchEvent(new KeyboardEvent("keydown", { key: "t", bubbles: true }))`
      );
    }
    if (args.density === "off") {
      await chrome.evaluate(
        `document.querySelector('button[aria-label="Density"][aria-pressed="true"]')?.click()`
      );
    }
    if (args.heatmap === "on") {
      await chrome.evaluate(
        `document.querySelector('button[aria-label="Heatmap"][aria-pressed="false"]')?.click()`
      );
    }
    await chrome.send("Emulation.setCPUThrottlingRate", { rate: Number(args.throttle) });
    await sleep(4000);
    await chrome.evaluate("window.__drawFrames.length = 0");
    const events = await chrome.trace(seconds * 1000);
    const [draws, drawSpanMs] = await chrome.evaluate<[number, number]>(
      "[window.__drawFrames.length, window.__drawFrames.at(-1) - window.__drawFrames[0]]"
    );
    const heapMb = (await chrome.heapUsed()) / 1e6;
    if (args.shots) {
      mkdirSync(args.shots, { recursive: true });
      writeFileSync(join(args.shots, `${view}-${vehicles}.png`), await chrome.screenshot());
    }
    return {
      view,
      vehicles,
      mapFps: ((draws - 1) / drawSpanMs) * 1000,
      ...analyse(events, seconds),
      heapMb,
      renderer,
    };
  } finally {
    await chrome.close();
    await server.close();
  }
}

function buildUi(): string {
  const out = mkdtempSync(join(tmpdir(), "moveet-bench-ui-"));
  const built = spawnSync("npx", ["vite", "build", "--outDir", out, "--emptyOutDir"], {
    cwd: join(ROOT, "apps/ui"),
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      VITE_API_URL: `http://127.0.0.1:${port}`,
      VITE_WS_URL: `ws://127.0.0.1:${port}`,
    },
  });
  if (built.status !== 0) throw new Error("UI build failed");
  return out;
}

const dist = args.dist ? resolve(args.dist) : buildUi();
const results: CaseResult[] = [];
try {
  for (const view of args.views.split(",")) {
    for (const count of args.counts.split(",").map(Number)) {
      const load = loadavg()[0].toFixed(1);
      const result = await runCase(dist, view, count);
      results.push(result);
      if (args.json) console.log(JSON.stringify({ ...result, load }));
      else console.log(`${view} ${count}: ${result.fps.toFixed(1)} fps (load average ${load})`);
    }
  }
} finally {
  if (!args.dist) rmSync(dist, { recursive: true, force: true });
}
if (!args.json) {
  console.log(`\nRenderer: ${results[0]?.renderer}\n`);
  console.table(
    results.map(({ renderer: _renderer, ...row }) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, typeof v === "number" ? Number(v.toFixed(1)) : v])
      )
    )
  );
}
process.exit(0);
