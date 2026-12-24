/** How often the page follows events that arrive faster than anyone can read. */
export const EVENT_PACE_MS = 250;

export interface Paced {
  (): void;
  /** Forgets a call still waiting and lets the next one through at once. */
  cancel(): void;
}

/**
 * Runs `run` at once, then at most every `everyMs`; calls in between end in one
 * run at the end of the pause. At a high tempo tens of events arrive each second,
 * one message each, and a render for every one would keep the page busy.
 */
export function paced(run: () => void, everyMs = EVENT_PACE_MS): Paced {
  let pause: ReturnType<typeof setTimeout> | undefined;
  let owed = false;
  const call = () => {
    if (pause !== undefined) {
      owed = true;
      return;
    }
    owed = false;
    pause = setTimeout(() => {
      pause = undefined;
      if (owed) call();
    }, everyMs);
    run();
  };
  const cancel = () => {
    clearTimeout(pause);
    pause = undefined;
    owed = false;
  };
  return Object.assign(call, { cancel });
}
