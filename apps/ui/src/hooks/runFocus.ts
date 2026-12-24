import { useEffect } from "react";

/**
 * The run somebody asked to see, from outside the Runs panel (a notice that a
 * run ended). The panel may not be open yet, so the request waits here for it.
 */
let requested: string | null = null;
let listener: (() => void) | null = null;

export function requestRun(id: string): void {
  requested = id;
  listener?.();
}

/** Hands each requested run to `open`, once. */
export function useRequestedRun(open: (id: string) => void): void {
  useEffect(() => {
    const take = () => {
      if (requested === null) return;
      const id = requested;
      requested = null;
      open(id);
    };
    listener = take;
    take();
    return () => {
      if (listener === take) listener = null;
    };
  });
}
