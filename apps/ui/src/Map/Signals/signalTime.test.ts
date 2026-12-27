import { describe, expect, it } from "vitest";
import { SignalTime } from "./signalTime";

const FRAME = 16;

/** Runs `time` for `ms` real ms against a simulator that starts at `from`. */
function run(time: SignalTime, now: number, from: number, rate: number, ms: number) {
  const steps: number[] = [];
  let last = time.tick(from, rate, now);
  for (let passed = FRAME; passed <= ms; passed += FRAME) {
    const shown = time.tick(from + passed * rate, rate, now + passed);
    steps.push(shown - last);
    last = shown;
  }
  return { last, steps };
}

describe("SignalTime", () => {
  it("starts at the simulator's time and keeps its pace", () => {
    const { last, steps } = run(new SignalTime(), 5000, 1_000_000, 4, 1600);
    expect(last).toBeCloseTo(1_000_000 + 1600 * 4);
    expect(Math.min(...steps)).toBeCloseTo(FRAME * 4);
    expect(Math.max(...steps)).toBeCloseTo(FRAME * 4);
  });

  it.each([400, -400])("takes up a clock message that is %d ms off, without a jump", (off) => {
    const time = new SignalTime();
    run(time, 0, 0, 1, 1600);
    const { last, steps } = run(time, 1600, 1600 + off, 1, 8000);
    expect(last).toBeCloseTo(9600 + off, 0);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(FRAME / 2 - 1e-6);
    expect(Math.max(...steps)).toBeLessThanOrEqual(FRAME * 1.5 + 1e-6);
  });

  it("stands still while paused, and goes on from there however long it took", () => {
    const time = new SignalTime();
    run(time, 0, 0, 1, 1600);
    expect(time.isStill(1600)).toBe(false);
    expect(time.tick(1600, 0, 1600)).toBeCloseTo(1600);
    expect(time.isStill(1600)).toBe(true);
    expect(time.tick(1600, 1, 601_600)).toBeCloseTo(1600);
    expect(time.tick(1616, 1, 601_616)).toBeCloseTo(1616);
  });

  it("closes in on the time it was paused at", () => {
    const time = new SignalTime();
    run(time, 0, 0, 1, 1600);
    time.tick(1900, 0, 1600);
    expect(time.isStill(1900)).toBe(false);
    expect(run(time, 1600, 1900, 0, 8000).last).toBeCloseTo(1900, 0);
    expect(time.isStill(1900)).toBe(true);
    // Never back.
    expect(time.tick(1500, 0, 9700)).toBeCloseTo(1900, 0);
  });

  it("changes speed from where it is", () => {
    const time = new SignalTime();
    run(time, 0, 0, 1, 1600);
    const { last, steps } = run(time, 1600, 1600, 10, 1600);
    expect(steps[0]).toBeCloseTo(FRAME * 10);
    expect(last).toBeCloseTo(17_600);
  });

  it("goes straight to another timeline", () => {
    const time = new SignalTime();
    run(time, 0, 900_000, 1, 1600);
    expect(time.tick(50, 1, 1616)).toBe(50);
  });
});
