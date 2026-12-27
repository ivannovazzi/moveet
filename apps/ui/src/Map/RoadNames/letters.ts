/** The letters of street names: how wide they are, and where each one goes. */
import { labelFontFamily } from "@/lib/mapLabels";

export const NAME_FONT_WEIGHT = 550;
/** Atlas pixels per em, which is also what letters are measured at. */
export const NAME_FONT_SIZE = 64;
/** Text on a line reads better a little apart. In em. */
const TRACKING = 0.025;
/** Without a canvas to measure on. */
const FALLBACK_ADVANCE = 0.56;

let context: CanvasRenderingContext2D | null | undefined;
const measured = new Map<string, number>();

/** Width of one letter, or of a pair with its kerning, in em. */
function advance(letters: string): number {
  let width = measured.get(letters);
  if (width !== undefined) return width;
  if (context === undefined) {
    context = document.createElement("canvas").getContext("2d");
    if (context) context.font = `${NAME_FONT_WEIGHT} ${NAME_FONT_SIZE}px ${labelFontFamily()}`;
  }
  width = context
    ? context.measureText(letters).width / NAME_FONT_SIZE
    : FALLBACK_ADVANCE * [...letters].length;
  measured.set(letters, width);
  return width;
}

/** From the middle of a letter's advance to the middle of its ink, em. */
export function inkMiddle(letter: string): number {
  const middle = advance(letter) / 2;
  if (!context) return 0;
  const { actualBoundingBoxLeft: left, actualBoundingBoxRight: right } =
    context.measureText(letter);
  return (right - left) / 2 / NAME_FONT_SIZE - middle;
}

/** The middle of each letter, in em from the middle of the text, and the length of that. */
export function letterMiddles(text: string): {
  letters: string[];
  middles: number[];
  width: number;
} {
  const letters = [...text];
  const middles: number[] = [];
  let pen = 0;
  letters.forEach((letter, i) => {
    const before = letters[i - 1];
    if (before) pen += TRACKING + advance(before + letter) - advance(before) - advance(letter);
    middles.push(pen + advance(letter) / 2);
    pen += advance(letter);
  });
  return { letters, middles: middles.map((middle) => middle - pen / 2), width: pen };
}

/** Length of a text in em. Leaves the kerning out, so it errs on the long side. */
export function textWidth(text: string): number {
  let width = 0;
  for (const letter of text) width += advance(letter) + TRACKING;
  return width;
}
