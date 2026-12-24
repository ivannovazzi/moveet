import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Text colours against the surfaces they are printed on, read from the tokens
 * themselves. Most labels here are 10 to 12px, so WCAG AA asks for 4.5:1, and a
 * token nudged for looks should not be able to drop below it unnoticed.
 */
const css = readFileSync(`${import.meta.dirname}/../index.css`, "utf8");

type Rgb = [number, number, number];

function token(name: string): Rgb {
  const value = css.match(new RegExp(`${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\);`));
  if (value) return oklch(Number(value[1]), Number(value[2]), Number(value[3]));
  throw new Error(`no opaque oklch value for ${name}`);
}

/** OKLCH to linear sRGB. */
function oklch(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.min(1, Math.max(0, c))) as Rgb;
}

const encode = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** `top` painted over `base` at `alpha`, blended in sRGB as browsers do. */
const over = (top: Rgb, base: Rgb, alpha: number): Rgb =>
  top.map((c, i) => decode(encode(c) * alpha + encode(base[i]) * (1 - alpha))) as Rgb;

const luminance = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function contrast(x: Rgb, y: Rgb): number {
  const [hi, lo] = [luminance(x), luminance(y)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const AA = 4.5;
const SURFACES = ["--color-card", "--color-popover", "--color-muted", "--color-secondary"];
const WHITE: Rgb = [1, 1, 1];

describe("text contrast", () => {
  it.each(SURFACES)("muted text reads on %s", (surface) => {
    expect(contrast(token("--color-muted-foreground"), token(surface))).toBeGreaterThanOrEqual(AA);
  });

  it.each(SURFACES)("accent text reads on %s, and on the accent's own tint of it", (surface) => {
    const ink = token("--text-color-accent");
    const tinted = over(token("--color-accent"), token(surface), 0.14);
    expect(contrast(ink, token(surface))).toBeGreaterThanOrEqual(AA);
    expect(contrast(ink, tinted)).toBeGreaterThanOrEqual(AA);
  });

  it.each(["--color-card", "--color-popover", "--color-muted"])(
    "error text reads on the error tint of %s",
    (surface) => {
      const tinted = over(token("--color-status-error"), token(surface), 0.12);
      expect(contrast(token("--text-color-status-error"), tinted)).toBeGreaterThanOrEqual(AA);
    }
  );

  it.each(["--color-accent-solid", "--color-error-solid"])("white reads on %s", (fill) => {
    expect(contrast(WHITE, token(fill))).toBeGreaterThanOrEqual(AA);
  });
});
