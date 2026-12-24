/**
 * What the simulator holds has been replaced as a whole, and no message lists
 * what is gone. Whoever keeps a list from the simulator reads it again.
 *
 * - `map`: another map is active. Everything placed on the old one is gone.
 * - `replay-ended`: the live simulation is back, after a replay drew its own
 *   vehicles, incidents and heat zones over it.
 */
export type WorldChange = "map" | "replay-ended";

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
