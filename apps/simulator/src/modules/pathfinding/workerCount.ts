import os from "os";

/** Highest accepted `PATHFINDING_WORKERS`. */
export const MAX_PATHFINDING_WORKERS = 64;

/**
 * Pathfinding workers when `PATHFINDING_WORKERS` is unset: one per CPU core, up
 * to four. Each worker reads the road network and keeps a graph of its own, so on
 * a large map every further one costs hundreds of megabytes and slows down the
 * start of the others. On a map of 294,000 nodes with 12 cores, six workers
 * planned 10,000 first routes only 8% sooner than four, for 45% more memory, and
 * eight were no faster.
 */
export function defaultPathfindingWorkers(): number {
  return Math.min(os.cpus().length, 4);
}
