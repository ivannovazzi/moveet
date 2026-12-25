/**
 * Dragging something drawn on the map, with a mouse, a pen or a finger.
 *
 * Pointer events and not mouse events, for two reasons. A finger that drags
 * sends no mouse events at all, only a tap does. And deck.gl pans on pointer
 * events, so holding back a `mousedown` never stopped the map from moving
 * along with what was dragged.
 */

/** A finger covers more than a cursor points at, and never holds quite still. */
const FINGER = { hit: 22, slop: 10 };

/** How far from a handle a press still takes it, given what a mouse has to hit. */
export function hitRadius(pointerType: string, mousePx: number): number {
  return pointerType === "touch" ? Math.max(FINGER.hit, mousePx) : mousePx;
}

/** How far a press may stray and still be a click. */
export function clickSlop(pointerType: string, mousePx: number): number {
  return pointerType === "touch" ? Math.max(FINGER.slop, mousePx) : mousePx;
}

/** A press that can begin a drag: the main button, or the first finger down. */
export function isMainPress(event: PointerEvent): boolean {
  return event.button === 0 && event.isPrimary;
}

interface DragHandlers {
  onMove: (event: PointerEvent) => void;
  onEnd: () => void;
  /** Undo it: a second finger came down, or the system took the touch away. */
  onCancel: () => void;
}

/**
 * Follows the pointer of `press` until it is released, also off the map. Call
 * it while the press is being handled. Returns a function that stops following
 * without calling anything.
 */
export function followPointer(press: PointerEvent, handlers: DragHandlers): () => void {
  const isOurs = (event: PointerEvent) => event.pointerId === press.pointerId;
  const move = (event: PointerEvent) => {
    if (isOurs(event)) handlers.onMove(event);
  };
  const up = (event: PointerEvent) => {
    if (!isOurs(event)) return;
    stop();
    handlers.onEnd();
  };
  const cancel = (event: PointerEvent) => {
    if (!isOurs(event)) return;
    stop();
    handlers.onCancel();
  };
  const down = (event: PointerEvent) => {
    if (isOurs(event)) return;
    stop();
    handlers.onCancel();
  };
  const stop = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("pointerdown", down, true);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("pointerdown", down, true);
  return stop;
}

/**
 * Swallows the one synthetic click a drag gesture emits on release.
 *
 * Guards against a gesture that produces no click (a finger's drag, a pointer
 * released outside the window, or a moved-drag whose click the browser drops):
 * the listener auto-expires on the next tick so it can't linger and eat the
 * user's next unrelated click. Re-arming clears any still-pending suppressor
 * first, so repeated gestures never stack listeners or timers.
 */
export function createClickSuppressor(): { arm: () => void; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const suppress = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    clear();
  };
  const clear = () => {
    clearTimeout(timer);
    window.removeEventListener("click", suppress, true);
  };
  return {
    arm: () => {
      clear();
      window.addEventListener("click", suppress, true);
      timer = setTimeout(clear, 0);
    },
    clear,
  };
}
