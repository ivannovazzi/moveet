/**
 * Worker thread for pathfinding on the road network.
 *
 * Receives its settings and the roads via `workerData` (see
 * {@link PathfindingWorkerData}) and answers route requests from the main thread
 * with the search `PATHFINDING_KERNEL` names: a contraction hierarchy or A*, in
 * Blood (WebAssembly) or TypeScript (see `../modules/pathfinding/routeKernel`).
 *
 * The roads come from the graph the main thread has built, in shared memory (see
 * `../modules/pathfinding/roadTables`), and so does the hierarchy, except in the
 * first worker: that one works it out and hands it over for the others.
 *
 * Protocol (nodes and edges by their number in the road tables):
 *   Request:   { type: 'findRoute', id: number, start: number, end: number, incidents?: RouteIncidents, restrictedHighways?: string[], arrival?: number }
 *   Response:  { type: 'result',    id: number, route: { edges: number[], distance: number } | null }
 *   Table:     { type: 'speedProfile', indices: Int32Array, speeds: Float32Array }  (no response;
 *              replaces the learned-speed table used by every later request)
 *   Weather:   { type: 'weather', factor: number }  (no response; replaces the global weather speed
 *              factor used by every later request)
 *   Hierarchy: { type: 'hierarchy', tables: CchTables }  (sent once, by a worker that was
 *              started without one)
 *   Fallback:  { type: 'kernelFallback', reason: string }  (sent once, when a Blood kernel was
 *              asked for and could not be used; routes keep coming from its TypeScript twin)
 *
 * The modules this file shares with the main thread use extensionless ESM specifiers
 * that plain Node cannot resolve, so esbuild bundles it into
 * `dist/workers/pathfinding-worker.cjs` at build time and `PathfindingPool` starts
 * that. The bundle must stay free of the zod/dotenv/pino config module.
 */

import { parentPort, workerData } from "worker_threads";
import fs from "fs";
import path from "path";
import type { CchTables } from "../modules/pathfinding/cch/cch";
import { clampWeatherFactor } from "../modules/pathfinding/cost";
import type { RoadTables } from "../modules/pathfinding/roadTables";
import type { RouteIncidents } from "../modules/pathfinding/roadGraph";
import { type PathfindingKernel, RouteKernel } from "../modules/pathfinding/routeKernel";

/**
 * Everything `PathfindingPool` hands a worker at spawn time. This is the only
 * channel by which configuration reaches a worker.
 */
export interface PathfindingWorkerData {
  roads: RoadTables;
  /** `PATHFINDING_KERNEL`: which search to run. */
  kernel: PathfindingKernel;
  /** The hierarchy of these roads, once a worker has worked it out. */
  hierarchy?: CchTables;
  /** `SPEED_PROFILE_MAX_SPEED_RATIO` when learned speeds are enabled, null when not. */
  speedProfileRatio: number | null;
}

export type PathfindingWorkerRequest =
  | { type: "speedProfile"; indices: Int32Array; speeds: Float32Array }
  | { type: "weather"; factor: number }
  | {
      type: "findRoute";
      id: number;
      start: number;
      end: number;
      incidents?: RouteIncidents;
      restrictedHighways?: string[];
      /** Edge a moving vehicle reaches `start` on. */
      arrival?: number;
    };

/**
 * The compiled Blood kernels: next to the bundle in `dist/workers` (put there by
 * `build:worker`), or the committed one when this file runs from source.
 */
function kernelWasmPath(): string {
  const bundled = path.join(__dirname, "pathfinding-kernel.wasm");
  return fs.existsSync(bundled)
    ? bundled
    : path.join(__dirname, "..", "..", "kernel", "pathfinding.wasm");
}

if (parentPort) {
  const port = parentPort;
  const { roads, kernel, hierarchy, speedProfileRatio } = workerData as PathfindingWorkerData;
  const routes = new RouteKernel(roads, {
    kernel,
    wasmPath: kernelWasmPath(),
    speedProfileRatio,
    hierarchy,
    onFallback: (reason) => port.postMessage({ type: "kernelFallback", reason }),
  });
  if (routes.hierarchy && !hierarchy) {
    port.postMessage({ type: "hierarchy", tables: routes.hierarchy.tables });
  }

  port.on("message", (msg: PathfindingWorkerRequest) => {
    if (msg.type === "speedProfile") {
      routes.graph.setSpeedOverrides(msg);
    } else if (msg.type === "weather") {
      routes.graph.setWeatherFactor(clampWeatherFactor(msg.factor));
    } else {
      const { start, end, incidents, restrictedHighways, arrival } = msg;
      let route = routes.findRoute(start, end, incidents, restrictedHighways, arrival);
      // Fallback: if no route found with highway restrictions, retry without
      if (!route && restrictedHighways && restrictedHighways.length > 0) {
        route = routes.findRoute(start, end, incidents, undefined, arrival);
      }
      port.postMessage({ type: "result", id: msg.id, route });
    }
  });
}
