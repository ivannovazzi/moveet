/**
 * The colour arithmetic behind the tests of the palette: tokens read from the
 * stylesheets, blended as browsers do, and compared as eyes do.
 */

/** Linear sRGB, 0 to 1. */
export type Rgb = [number, number, number];

const clamp = (color: number[]) => color.map((c) => Math.min(1, Math.max(0, c))) as Rgb;

/** OKLCH to linear sRGB. */
export function oklch(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return clamp([
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]);
}

/** The value of an opaque `oklch()` token in a stylesheet. */
export function readToken(css: string, name: string): Rgb {
  const value = css.match(new RegExp(`${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\);`));
  if (value) return oklch(Number(value[1]), Number(value[2]), Number(value[3]));
  throw new Error(`no opaque oklch value for ${name}`);
}

const encode = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** From and to the 0 to 255 of a canvas. */
export const fromBytes = (bytes: ArrayLike<number>): Rgb =>
  [bytes[0], bytes[1], bytes[2]].map((c) => decode(c / 255)) as Rgb;
export const toBytes = (color: Rgb) =>
  color.map((c) => Math.round(encode(c) * 255)) as [number, number, number];

/** `top` painted over `base` at `alpha`, blended in sRGB as browsers do. */
export const over = (top: Rgb, base: Rgb, alpha: number): Rgb =>
  top.map((c, i) => decode(encode(c) * alpha + encode(base[i]) * (1 - alpha))) as Rgb;

/**
 * How a colour looks to eyes without one of the three kinds of cone (Machado,
 * Oliveira and Fernandes 2009, full severity).
 */
const EYES = {
  "full colour vision": [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};
export type Eyes = keyof typeof EYES;
export const ALL_EYES = Object.keys(EYES) as Eyes[];

function oklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** How far apart two colours are to these eyes, in OKLab x 100. Under 8 is not told apart safely. */
export function difference(x: Rgb, y: Rgb, eyes: Eyes = "full colour vision"): number {
  const see = (color: Rgb) =>
    oklab(
      clamp(EYES[eyes].map((row) => row[0] * color[0] + row[1] * color[1] + row[2] * color[2]))
    );
  const [a, b] = [see(x), see(y)];
  return 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
