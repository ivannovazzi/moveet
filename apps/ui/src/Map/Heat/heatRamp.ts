import type { RampStop } from "./colorRamp";

/** From nothing over a dim violet to the brightest, so that brighter is always more. */
export const HEAT_STOPS: readonly RampStop[] = [
  { color: "var(--color-heat-1)", alpha: 0 },
  { color: "var(--color-heat-1)", alpha: 0.32 },
  { color: "var(--color-heat-2)", alpha: 0.62 },
  { color: "var(--color-heat-3)", alpha: 0.8 },
  { color: "var(--color-heat-4)", alpha: 0.9 },
  { color: "var(--color-heat-5)", alpha: 0.95 },
];
