import os from "os";
import { type PathfindingKernel, usesHierarchy } from "./routeKernel";

/** Highest accepted `PATHFINDING_WORKERS`. */
export const MAX_PATHFINDING_WORKERS = 64;

/**
 * Pathfinding workers when `PATHFINDING_WORKERS` is unset: two for the contraction
 * hierarchy, or one with fewer than four CPU cores, and for A* one per core up to
 * four. The workers share the roads and the hierarchy, but each keeps prices and
 * working memory of its own.
 *
 * Measured with the hierarchy on a map of 294,000 nodes with 12 cores: one worker
 * plans 10,000 first routes in 0.7 s, two in 0.5 s and four in 0.4 s, for about 0.13
 * and 0.4 GB more memory, and a headless minute of 10,000 vehicles takes 12 to 13 s
 * with any of them. The second one also keeps routes coming while the other prices
 * the map again or is being replaced. With A*, when each worker still had a graph of
 * its own, six were only 8% faster than four and eight were no faster.
 */
export function defaultPathfindingWorkers(kernel: PathfindingKernel): number {
  const cores = os.cpus().length;
  if (usesHierarchy(kernel)) return cores < 4 ? 1 : 2;
  return Math.min(cores, 4);
}
