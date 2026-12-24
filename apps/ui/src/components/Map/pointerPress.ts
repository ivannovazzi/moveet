/**
 * Which of deck.gl's "clicks" are clicks.
 *
 * Deck reports a tap for any button released within 250 ms, and only after
 * waiting to see whether a double click follows. A short right click therefore
 * opened the context menu and then, some 300 ms later, arrived as a click on the
 * map that closed it again (or picked the vehicle under the pointer). Ctrl+click
 * on a Mac does the same with the primary button.
 *
 * A plain module store, like `providers/controls`: `DeckGLMap` notes the presses
 * and the layers that take clicks ask about them.
 */
let menuOpenedOnPress = false;

/** A pointer went down on the map: a new press, with no menu yet. */
export function notePress(): void {
  menuOpenedOnPress = false;
}

/** The current press opened the context menu. */
export function noteContextMenu(): void {
  menuOpenedOnPress = true;
}

/** True for a primary click that did not also open the context menu. */
export function isPlainClick(event?: { srcEvent?: object }): boolean {
  const button = (event?.srcEvent as { button?: number } | undefined)?.button ?? 0;
  return button === 0 && !menuOpenedOnPress;
}
