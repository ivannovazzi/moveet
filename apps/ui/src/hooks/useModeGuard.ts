import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusReturn } from "@/lib/focusReturn";

export interface PendingModeChange {
  /** What the change would throw away, phrased as an object ("the 4-point geofence"). */
  loses: string;
  /** The confirming button, when it is not "Discard". */
  label?: string;
  run: () => void;
}

/**
 * A question of the action's own, asked whether or not a mode is holding work:
 * resetting throws away the run, which no mode knows about.
 */
export interface GuardQuestion {
  loses: string;
  label: string;
}

export interface ModeGuard {
  /** Set while a confirmation is on screen. */
  pending: PendingModeChange | null;
  /**
   * Run `action` now, or hold it behind a confirmation when the active mode is
   * carrying work that switching would destroy, or when the action brings a
   * question of its own.
   */
  request: (action: () => void, question?: GuardQuestion) => void;
  /** Run the held action. */
  confirm: () => void;
  /** Drop the held action and stay where we are. */
  dismiss: () => void;
}

/**
 * Guards the transitions that used to silently destroy in-flight map work:
 * clicking Fleet › Dispatch mid-polygon dropped every vertex, and Reset wiped a
 * dispatch selection with no warning. Entry points route through `request`, and
 * the dock renders the confirmation in its centre slot — the same place the
 * mode itself is reported, so the question appears where the work is.
 *
 * @param dirty What the active mode would lose, or `null` when it holds nothing
 *   (see `ModeDescriptor.dirty`).
 */
export function useModeGuard(dirty: string | null): ModeGuard {
  const [pending, setPending] = useState<PendingModeChange | null>(null);
  const rememberFocus = useFocusReturn(pending !== null, { fallbackId: "dock-reset" });

  // Read at call time so `request` stays stable while a mode's dirtiness
  // changes on every vertex/selection.
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Run outside the state updater: an effect inside one fires twice under
  // StrictMode, which would dispatch (or discard) the same thing twice.
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const request = useCallback(
    (action: () => void, question?: GuardQuestion) => {
      const loses = dirtyRef.current;
      // Asked again while asking, the first opener is still the one to go back to.
      if ((question || loses) && !pendingRef.current) rememberFocus();
      if (question) {
        setPending({
          ...question,
          loses: loses ? `${question.loses} and ${loses}` : question.loses,
          run: action,
        });
        return;
      }
      if (!loses) {
        action();
        return;
      }
      setPending({ loses, run: action });
    },
    [rememberFocus]
  );

  const confirm = useCallback(() => {
    const held = pendingRef.current;
    setPending(null);
    held?.run();
  }, []);

  const dismiss = useCallback(() => setPending(null), []);

  // The mode let go of its work while we were asking (it finished, or the user
  // exited it another way). The obstacle is gone, so honour what was asked for
  // rather than making them click twice. Not so for a question the action
  // brought itself: the mode was never what it asked about.
  useEffect(() => {
    if (dirty === null && pending && !pending.label) {
      pending.run();
      setPending(null);
    }
  }, [dirty, pending]);

  return useMemo(
    () => ({ pending, request, confirm, dismiss }),
    [pending, request, confirm, dismiss]
  );
}

/**
 * Leaving the active mode, by Escape or by the rail's Cancel: one act, one way.
 *
 * A drawn outline is minutes of careful clicking and Escape is one key, so a
 * geofence is asked about like everything else that would discard it. The other
 * modes hold a pick or two and just end.
 */
export function useGuardedExit(
  descriptor: { kind: string; exit: () => void } | null | undefined,
  request: ModeGuard["request"]
): () => void {
  const latest = useRef(descriptor);
  latest.current = descriptor;
  return useCallback(() => {
    if (latest.current?.kind !== "draw-geofence") {
      latest.current?.exit();
      return;
    }
    request(() => {
      // Finished while the question stood: nothing is left to leave.
      if (latest.current?.kind === "draw-geofence") latest.current.exit();
    });
  }, [request]);
}
