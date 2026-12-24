import client from "./client";

/**
 * Runs `load` now, and again on every later connection: what the simulator
 * holds in memory (jobs, fleets, incidents) is gone after a restart, and no
 * message says so.
 *
 * The first connection comes right after the first load, so it only loads again
 * when that one failed, e.g. because the page was open before the simulator.
 * `load` resolves to whether it succeeded. Returns the cleanup.
 */
export function loadAndResync(load: () => Promise<boolean>): () => void {
  let current = true;
  load().then((ok) => {
    if (!ok) current = false;
  });
  const onConnect = () => {
    if (!current) void load();
    current = false;
  };
  client.onConnect(onConnect);
  return () => client.offConnect(onConnect);
}
