import { onWorldChange } from "@/data/worldChange";
import client from "./client";

/**
 * Runs `load` now, and again on every later connection: what the simulator
 * holds in memory (jobs, fleets, incidents) is gone after a restart, and no
 * message says so. The same goes for a switch to another map and for the end of
 * a replay, so it runs `load` after those too.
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
  const stopWatching = onWorldChange((change) => {
    if (change === "map" || change === "replay-ended") void load();
  });
  return () => {
    client.offConnect(onConnect);
    stopWatching();
  };
}

/**
 * The same for what neither a map switch nor a replay replaces. It loads on the
 * first connection too, whether or not the first load got through.
 */
export function loadOnEveryConnection(load: () => Promise<boolean>): () => void {
  const onConnect = () => void load();
  onConnect();
  client.onConnect(onConnect);
  return () => client.offConnect(onConnect);
}
