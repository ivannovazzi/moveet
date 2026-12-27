/**
 * What the main road of a signal shows, and for how much longer. A state is a
 * function of the simulated time alone (`signals.ts` in the simulator), so it is
 * worked out here from the plan, and not asked for.
 */
import type { SignalDTO } from "@moveet/shared-types";

/** Seconds: what the simulated time is shifted by, the cycle, its green, its amber. */
export type SignalTiming = [shift: number, cycle: number, green: number, amber: number];

/** The first phase is the main road's. */
export function signalTiming({ offsetSeconds, cycleSeconds, phases }: SignalDTO): SignalTiming {
  const [main] = phases;
  return [
    offsetSeconds - main.startSeconds + cycleSeconds,
    cycleSeconds,
    main.greenSeconds,
    main.amberSeconds,
  ];
}

const commonDivisor = (a: number, b: number): number => (b < 1e-6 ? a : commonDivisor(b, a % b));

/**
 * After this many seconds every signal is back where it was. A shader cannot
 * hold the simulated time to the second, but it can hold what is left over
 * after a whole number of these.
 */
export function commonCycle(timings: readonly SignalTiming[]): number {
  const cycles = new Set(timings.map(([, cycle]) => cycle));
  return [...cycles].reduce((all, cycle) => (all / commonDivisor(all, cycle)) * cycle, 1);
}

/**
 * The formula, for the vertex shader. `signalLamp` is 0 for red, 1 for amber and
 * 2 for green; `signalLeft` is the share of that state still to come. Red
 * includes the seconds in which everybody has red.
 */
export const SIGNAL_PHASE_GLSL = `\
float signalInto(float time, float shift, float cycle) {
  return mod(time + shift, cycle);
}
float signalLamp(float into, float green, float amber) {
  return into < green ? 2.0 : into < green + amber ? 1.0 : 0.0;
}
float signalLeft(float into, float cycle, float green, float amber) {
  return into < green
    ? 1.0 - into / green
    : into < green + amber
      ? 1.0 - (into - green) / amber
      : (cycle - into) / (cycle - green - amber);
}
`;
