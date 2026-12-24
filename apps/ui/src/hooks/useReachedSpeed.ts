import { useRef } from "react";
import type { ClockState } from "@/types";

/** Falling this far short of the speed asked for is worth telling. */
const BEHIND = 0.9;
/** And it is over once it reaches this much, so it does not come and go. */
const CAUGHT_UP = 0.95;

/**
 * The speed the simulation really runs at while the simulator cannot keep up with
 * the one asked for, or null while it does (or is stopped, or has not said).
 */
export function useReachedSpeed(clock: ClockState, running: boolean): number | null {
  const behind = useRef(false);
  const { speedMultiplier, achievedMultiplier } = clock;
  if (!running || achievedMultiplier === undefined || speedMultiplier <= 0) {
    behind.current = false;
    return null;
  }
  const share = achievedMultiplier / speedMultiplier;
  behind.current = share < (behind.current ? CAUGHT_UP : BEHIND);
  return behind.current ? achievedMultiplier : null;
}
