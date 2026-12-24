import { useSyncExternalStore } from "react";

/**
 * What the traffic signal layer and the rest of the app tell each other, as a
 * tiny module store.
 *
 * The layer lives inside the map. The WebSocket filter that has to ask for
 * signal changes is put together at the app root (`useSubscribeFilter`), and
 * the key that toggles the layer sits in the left rail.
 *
 * - `idle`: nothing known (never looked at, or the request failed)
 * - `ready`: there are signals to draw
 * - `none`: this map has none
 * - `simple`: the simple traffic model runs, which ignores them
 */
export type SignalsStatus = "idle" | "ready" | "none" | "simple";

interface State {
  /** The layer is drawing, so signal changes are wanted. */
  wanted: boolean;
  status: SignalsStatus;
  /** Counts the subscriptions sent, for the layer to load the states after one. */
  subscribed: number;
}

const INITIAL: State = { wanted: false, status: "idle", subscribed: 0 };
let state = INITIAL;
const listeners = new Set<() => void>();

function update(change: Partial<State>): void {
  const keys = Object.keys(change) as (keyof State)[];
  if (keys.every((key) => state[key] === change[key])) return;
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const setSignalsWanted = (wanted: boolean): void => update({ wanted });
export const setSignalsStatus = (status: SignalsStatus): void => update({ status });
export const signalsSubscribed = (): void => update({ subscribed: state.subscribed + 1 });

export const useSignalsWanted = (): boolean => useSyncExternalStore(subscribe, () => state.wanted);
export const useSignalsStatus = (): SignalsStatus =>
  useSyncExternalStore(subscribe, () => state.status);
export const useSignalsSubscribed = (): number =>
  useSyncExternalStore(subscribe, () => state.subscribed);

/** Test hook. */
export const resetSignalsStore = (): void => update(INITIAL);
