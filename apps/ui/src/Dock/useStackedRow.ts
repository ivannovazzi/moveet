import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** The row's own column gap, twice: either side of the deck. */
const ROW_GAPS = 16;

/**
 * The width the deck would take with every key on one line.
 *
 * The deck wraps its keys when it has to, so its current width says nothing
 * about the width it wants. The styles are set and taken back in one go,
 * before the browser paints or any observer runs.
 */
function naturalWidth(deck: HTMLElement): number {
  const { width, maxWidth, flexShrink } = deck.style;
  deck.style.width = "max-content";
  deck.style.maxWidth = "none";
  deck.style.flexShrink = "0";
  const natural = deck.offsetWidth;
  deck.style.width = width;
  deck.style.maxWidth = maxWidth;
  deck.style.flexShrink = flexShrink;
  return natural;
}

/**
 * Whether the dock row needs two lines: true when the deck's keys and the
 * section keys do not fit side by side.
 *
 * A breakpoint cannot answer this. The deck is 300px wide during a run and
 * more than twice that during a dispatch, and the room it has depends on the
 * console as much as on the window. So the row is measured, and re-measured
 * when it resizes, when the deck does, and when `activity` changes.
 */
export function useStackedRow(
  rowRef: React.RefObject<HTMLElement | null>,
  deckRef: React.RefObject<HTMLElement | null>,
  wingRef: React.RefObject<HTMLElement | null>,
  activity: string
): boolean {
  const [stacked, setStacked] = useState(false);
  const stackedRef = useRef(stacked);

  const measure = useCallback(() => {
    const row = rowRef.current;
    const deck = deckRef.current;
    const wing = wingRef.current;
    if (!row || !deck || !wing || !row.offsetWidth) return;
    const next = naturalWidth(deck) + wing.offsetWidth + ROW_GAPS > row.offsetWidth;
    if (next === stackedRef.current) return;
    stackedRef.current = next;
    setStacked(next);
  }, [rowRef, deckRef, wingRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: another activity is another set of keys.
  useLayoutEffect(measure, [measure, activity]);

  useEffect(() => {
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (rowRef.current) observer?.observe(rowRef.current);
    if (deckRef.current) observer?.observe(deckRef.current);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, rowRef, deckRef]);

  return stacked;
}
