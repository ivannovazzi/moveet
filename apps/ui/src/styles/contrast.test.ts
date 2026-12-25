import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { over, readToken, type Rgb } from "@/test/color";

/**
 * Text colours against the surfaces they are printed on, read from the tokens
 * themselves. Most labels here are 10 to 12px, so WCAG AA asks for 4.5:1, and a
 * token nudged for looks should not be able to drop below it unnoticed.
 */
const css = readFileSync(`${import.meta.dirname}/../index.css`, "utf8");

const token = (name: string) => readToken(css, name);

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
