import os from "os";
import { type PathfindingKernel, usesHierarchy } from "./routeKernel";

/** Highest accepted `PATHFINDING_WORKERS`. */
export const MAX_PATHFINDING_WORKERS = 64;

/**
 * Pathfinding workers when `PATHFINDING_WORKERS` is unset: two for the
 * contraction hierarchy, or one with fewer than four CPU cores, and for A* one per
 * core up to four. Each worker reads
 * the road network and keeps a graph of its own, so on a large map every further
 * one costs hundreds of megabytes and slows down the start of the others.
 *
 * Measured on a map of 294,000 nodes with 12 cores. With the hierarchy, one worker
 * plans 10,000 first routes in 1.6 s, two in 0.9 s and four in 0.6 s, for about
 * 0.6 and 2.4 GB more memory; a headless minute of 10,000 vehicles takes 21, 20 and
 * 22 s. The second one also keeps routes coming while the
 * other prices the map again or is being replaced. With A*, six workers were only
 * 8% faster than four, for 45% more memory, and eight were no faster.
 */
export function defaultPathfindingWorkers(kernel: PathfindingKernel): number {
  const cores = os.cpus().length;
  if (usesHierarchy(kernel)) return cores < 4 ? 1 : 2;
  return Math.min(cores, 4);
}
