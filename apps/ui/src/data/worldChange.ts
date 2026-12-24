/**
 * What the simulator holds has been replaced as a whole, and no message lists
 * what is gone. Whoever keeps a list from the simulator reads it again.
 *
 * - `map`: another map is active. Everything placed on the old one is gone.
 * - `replay-started`: what arrives from here on was recorded, until
 * - `replay-ended`: the live simulation is back, after a replay drew its own
 *   vehicles, incidents and heat zones over it.
 * - `new-run`: the simulation was reset, or the simulator restarted. What
 *   happened in the last run is over. The lists themselves are not read again
 *   for this one: the reset message and the new connection see to that.
 */
export type WorldChange = "map" | "replay-started" | "replay-ended" | "new-run";

const listeners = new Set<(change: WorldChange) => void>();

export function announceWorldChange(change: WorldChange): void {
  for (const listener of [...listeners]) listener(change);
}

/** Calls `listener` on every change until the returned function is called. */
export function onWorldChange(listener: (change: WorldChange) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
