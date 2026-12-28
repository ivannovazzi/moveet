/** What the shader needs of each hexagon, in one buffer that is written anew for each count. */
import type { RGBAColor } from "./densityView";
import type { HexCount } from "./hexCount";

/** Its middle, the colour it had and the colour it gets. */
export const BYTES_PER_HEX = 16;

/**
 * Which of `steps` equal parts of the range a count is in, which is how the
 * legend divides it too (`quantizeBreaks`).
 */
export function stepOf(count: number, [min, max]: readonly [number, number], steps: number) {
  if (max <= min) return 0;
  return Math.min(steps - 1, Math.floor(((count - min) / (max - min)) * steps));
}

export class HexInstances {
  count = 0;
  private data = new ArrayBuffer(0);
  private places = new Float32Array(0);
  private colors = new Uint8Array(0);

  get byteLength(): number {
    return this.count * BYTES_PER_HEX;
  }

  get bytes(): Uint8Array {
    return this.colors.subarray(0, this.byteLength);
  }

  /** Lay out the hexagons of `now` and those of `before` that emptied. Returns whether any looks different. */
  fill(now: HexCount, before: HexCount, colorRange: readonly RGBAColor[]): boolean {
    const most = now.cells + before.cells;
    if (most * BYTES_PER_HEX > this.data.byteLength) {
      this.data = new ArrayBuffer(most * 2 * BYTES_PER_HEX);
      this.places = new Float32Array(this.data);
      this.colors = new Uint8Array(this.data);
    }
    const steps = colorRange.length;
    const range = now.range();
    const lastRange = before.range();
    let isChanged = false;
    let i = 0;
    if (range) {
      for (let cell = 0; cell < now.cells; cell++) {
        const count = now.counts[cell];
        const last = before === now ? count : before.countIn(now, cell);
        const color = colorRange[stepOf(count, range, steps)];
        const lastColor = last > 0 && lastRange ? colorRange[stepOf(last, lastRange, steps)] : null;
        this.put(i++, now.x(cell), now.y(cell), lastColor, color);
        isChanged ||= color !== lastColor;
      }
    }
    if (before !== now && lastRange) {
      for (let cell = 0; cell < before.cells; cell++) {
        if (now.countIn(before, cell) > 0) continue;
        const color = colorRange[stepOf(before.counts[cell], lastRange, steps)];
        this.put(i++, before.x(cell), before.y(cell), color, null);
        isChanged = true;
      }
    }
    this.count = i;
    return isChanged;
  }

  /** Without a colour it is not there. */
  private put(i: number, x: number, y: number, from: RGBAColor | null, to: RGBAColor | null) {
    this.places[i * 4] = x;
    this.places[i * 4 + 1] = y;
    for (let k = 0; k < 4; k++) {
      this.colors[i * BYTES_PER_HEX + 8 + k] = from ? from[k] : 0;
      this.colors[i * BYTES_PER_HEX + 12 + k] = to ? to[k] : 0;
    }
  }
}
