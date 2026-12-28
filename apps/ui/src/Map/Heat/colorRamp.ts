/**
 * Smooth colour scales for what is drawn in shaders. The legend and the map take
 * their colours from the same list, so they cannot differ.
 */
import { resolveMapColor } from "@/lib/mapColor";

/** `[r, g, b, a]`, 0-255. */
export type RampColor = [number, number, number, number];

export interface RampStop {
  /** A CSS colour or `var(--token)`. */
  color: string;
  /** Opacity, 0 to 1. */
  alpha: number;
}

/** From `b` at 0 to `c` at 1 without a kink at either (Catmull-Rom). */
function ease(a: number, b: number, c: number, d: number, t: number): number {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
}

/** `count` colours along a smooth line through the evenly spaced `stops`. */
export function sampleRamp(stops: readonly RampStop[], count: number): RampColor[] {
  const colors = stops.map(({ color, alpha }) => resolveMapColor(color, Math.round(alpha * 255)));
  const at = (i: number) => colors[Math.min(colors.length - 1, Math.max(0, i))];
  return Array.from({ length: count }, (_, step) => {
    const place = (step / (count - 1)) * (colors.length - 1);
    const i = Math.min(colors.length - 2, Math.floor(place));
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    return a.map((_, k) =>
      Math.round(Math.min(255, Math.max(0, ease(a[k], b[k], c[k], d[k], place - i))))
    ) as RampColor;
  });
}

/** Colours in the texture a shader looks the ramp up in. */
export const RAMP_TEXELS = 256;
