/** Presses as browsers report them, for what listens to the DOM and not to React. */

type Kind = "mouse" | "touch";
interface PointerOptions {
  pointerType?: Kind;
  pointerId?: number;
  isPrimary?: boolean;
}

const MOUSE_TWIN: Record<string, string> = {
  pointerdown: "mousedown",
  pointermove: "mousemove",
  pointerup: "mouseup",
};

/**
 * One step of a drag. A mouse sends the mouse event right after the pointer
 * event; a finger that drags sends pointer events only.
 */
export function firePointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  clientX: number,
  clientY: number,
  { pointerType = "mouse", pointerId = 1, isPrimary = true }: PointerOptions = {}
): PointerEvent {
  const init = { clientX, clientY, button: 0, bubbles: true, cancelable: true };
  const event = new PointerEvent(type, { ...init, pointerType, pointerId, isPrimary });
  target.dispatchEvent(event);
  if (pointerType === "mouse" && type in MOUSE_TWIN) {
    target.dispatchEvent(new MouseEvent(MOUSE_TWIN[type], init));
  }
  return event;
}
