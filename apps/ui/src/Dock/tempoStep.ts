/**
 * One step up or down the tempo presets, published for the keyboard.
 *
 * Same shape as `Zoom/fitNetwork`: the clock is owned by the dock, the keyboard
 * dispatcher is the app's, and one registered function is all they share.
 */
type Step = (direction: 1 | -1) => void;

let stepAction: Step | null = null;

/** Register (or, with `null`, withdraw) the action. Called by `Dock`. */
export function setTempoStep(action: Step | null): void {
  stepAction = action;
}

/** A no-op while the dock is not on screen. */
export function stepTempo(direction: 1 | -1): void {
  stepAction?.(direction);
}
