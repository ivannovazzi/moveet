import { describe, expect, it } from "vitest";
import { VehicleMotion } from "./vehicleMotion";

const M = 1 / 111_320;
const TICK = 500;
/** The simulator's clock is not the page's. */
const EPOCH = 1_700_000_000_000;

/**
 * Drives one vehicle through the reports of successive ticks and draws it sixty
 * times a second, as the map does.
 */
class Drive {
  readonly motion = new VehicleMotion();
  readonly drawn: { now: number; lat: number; lng: number; heading: number }[] = [];
  private now = 0;
  private frames = 0;
  private tick = 0;

  /** Report tick number `tick`, `late` ms after it is due. */
  report(
    lat: number,
    lng = 0,
    { late = 0, jumped = false, corners = [] as number[], heading = 0, ticks = 1 } = {}
  ): this {
    const from = EPOCH + this.tick * TICK;
    this.tick += ticks;
    this.drawUntil(this.tick * TICK + late);
    this.motion.begin({ at: EPOCH + this.tick * TICK, from }, this.now);
    const path = Float64Array.from(corners);
    this.motion.report(0, 1, lat, lng, heading, 36, jumped, path, corners.length / 2);
    return this;
  }

  /** A tick in which the vehicle did not move, and so is not mentioned. */
  rest(late = 0): this {
    this.tick++;
    this.drawUntil(this.tick * TICK + late);
    this.motion.begin(
      { at: EPOCH + this.tick * TICK, from: EPOCH + (this.tick - 1) * TICK },
      this.now
    );
    return this;
  }

  drawUntil(end: number): this {
    for (let at = this.nextFrame; at <= end; at = this.nextFrame) {
      this.now = at;
      this.frames++;
      this.frame();
    }
    this.now = end;
    return this;
  }

  drawFor(ms: number): this {
    return this.drawUntil(this.now + ms);
  }

  /** No frames for a while, as in a hidden tab. */
  skip(ms: number): this {
    this.now += ms;
    this.frames = Math.floor((this.now * 60) / 1000);
    return this;
  }

  private get nextFrame(): number {
    return ((this.frames + 1) * 1000) / 60;
  }

  private frame(): void {
    this.motion.advance(this.now);
    this.motion.beginDrawing();
    if (!this.motion.locate(0)) return;
    const [lat, lng] = this.motion.at;
    this.motion.turn(0);
    this.drawn.push({ now: this.now, lat, lng, heading: this.motion.at[2] });
  }

  /** Metres north gained in each frame drawn after `since`. */
  steps(since = 0): number[] {
    const frames = this.drawn.filter((f) => f.now >= since);
    return frames.slice(1).map((f, i) => (f.lat - frames[i].lat) / M);
  }

  get last() {
    return this.drawn[this.drawn.length - 1];
  }
}

describe("VehicleMotion", () => {
  it("moves at an even speed however unevenly the reports arrive", () => {
    const drive = new Drive().report(0);
    const lateness = [0, 60, 10, 90, 0, 30, 100, 5, 70, 0, 45, 95, 20, 0, 80];
    for (let i = 1; i < 60; i++) {
      drive.report(i * 5 * M, 0, { late: lateness[i % lateness.length] });
    }
    // 10 m/s at 60 fps. The first seconds go into learning how late reports are.
    const steps = drive.steps(10_000);
    expect(Math.min(...steps)).toBeGreaterThan((10 / 60) * 0.85);
    expect(Math.max(...steps)).toBeLessThan((10 / 60) * 1.15);
  });

  it("never goes past the last report, nor back", () => {
    const drive = new Drive().report(0);
    for (let i = 1; i <= 8; i++) drive.report(i * 5 * M);
    drive.drawFor(3000);
    expect(drive.last.lat).toBeCloseTo(40 * M, 9);
    expect(Math.min(...drive.steps())).toBeGreaterThanOrEqual(0);
    expect(Math.max(...drive.drawn.map((f) => f.lat))).toBeLessThanOrEqual(40 * M + 1e-12);
  });

  it("sets off from a long stand without a leap or a crawl", () => {
    const drive = new Drive().report(0).report(5 * M);
    for (let i = 0; i < 30; i++) drive.rest();
    drive
      .report(10 * M)
      .report(15 * M)
      .drawFor(2000);
    const steps = drive.steps();
    expect(Math.max(...steps)).toBeLessThan((10 / 60) * 1.3);
    // Ten metres in the two steps it drove, and not spread over the stand.
    expect(steps.filter((s) => s > 1e-6).length).toBeLessThan(100);
  });

  it("goes around the corners it is told of", () => {
    const drive = new Drive().report(0).report(0);
    drive.report(50 * M, 50 * M, { corners: [50 * M, 0] }).drawFor(1500);
    const cut = drive.drawn.map(({ lat, lng }) => Math.min(Math.abs(lat - 50 * M), Math.abs(lng)));
    expect(Math.max(...cut)).toBeLessThan(0.01 * M);
    const speeds = drive.drawn.slice(1).map((f, i) => {
      const before = drive.drawn[i];
      return Math.abs(f.lat - before.lat) + Math.abs(f.lng - before.lng);
    });
    expect(Math.max(...speeds)).toBeLessThan((100 * M * 1.3 * (1000 / 60)) / TICK);
  });

  it("animates a long way when the clock runs fast, and leaps only when told to", () => {
    const drive = new Drive()
      .report(0)
      .report(400 * M)
      .report(800 * M)
      .drawFor(1500);
    expect(Math.max(...drive.steps())).toBeLessThan(20);
    drive.report(5000 * M, 0, { jumped: true }).drawFor(1500);
    expect(drive.steps().filter((s) => s > 100)).toEqual([expect.closeTo(4200, 0)]);
  });

  it("turns into a new direction over several frames, by the shorter way", () => {
    const drive = new Drive().report(0).report(5 * M, 0);
    drive
      .report(5 * M, -5 * M)
      .report(5 * M, -10 * M)
      .drawFor(1500);
    const headings = drive.drawn.map((f) => f.heading);
    const turns = headings.slice(1).map((h, i) => h - headings[i]);
    expect(Math.max(...turns.map(Math.abs))).toBeLessThan(15);
    expect((drive.last.heading + 360) % 360).toBeCloseTo(270, 0);
    expect(Math.max(...turns)).toBeLessThanOrEqual(0);
  });

  it("is where the simulator has it as soon as the page is seen again", () => {
    const drive = new Drive().report(0);
    for (let i = 1; i <= 4; i++) drive.report(i * 5 * M);
    for (let i = 5; i <= 100; i++) {
      drive.skip(TICK);
      drive.motion.begin({ at: EPOCH + (i + 1) * TICK, from: EPOCH + i * TICK }, (i + 1) * TICK);
      drive.motion.report(0, 1, i * 5 * M, 0, 0, 36, false);
    }
    const seen = drive.drawn.length;
    drive.drawFor(20);
    expect(drive.drawn[seen].lat).toBeGreaterThan(490 * M);
  });

  it("does not draw a vehicle whose reports have ended, until they resume", () => {
    const { motion } = new Drive().report(0).report(5 * M);
    motion.lose(0, 1);
    motion.advance(2000);
    expect(motion.locate(0)).toBe(false);
    motion.settle(0, 1, 7 * M, 0, 0, 0);
    expect(motion.locate(0)).toBe(false);
    motion.begin({ at: EPOCH + 9000, from: EPOCH + 8500 }, 9000);
    motion.report(0, 1, 900 * M, 0, 0, 36, true);
    expect(motion.locate(0)).toBe(true);
    expect(motion.at[0]).toBe(900 * M);
  });

  it("does not leap when a report is late with the clock sped up", () => {
    // 840 m/s: fifty times 60 km/h.
    const step = 420 * M;
    const drive = new Drive().report(0);
    for (let i = 1; i < 30; i++) drive.report(i * step, 0, { late: i === 25 ? 200 : 0 });
    expect(Math.max(...drive.steps(5_000))).toBeLessThan((840 / 60) * 1.3);
  });

  it("goes on from where it stood when the simulator stalls for most of a second", () => {
    const drive = new Drive().report(0);
    for (let i = 1; i < 40; i++)
      drive.report(i * 5 * M, 0, { late: i === 25 ? 900 : i === 26 ? 400 : 0 });
    // 10 m/s, and a little more while it makes up for the pause.
    const steps = drive.steps(5_000);
    expect(Math.max(...steps)).toBeLessThan((10 / 60) * 1.3);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  });

  it("points along the road through a bend taken with the clock sped up", () => {
    const drive = new Drive().report(0);
    for (let i = 1; i < 12; i++) drive.report(i * 420 * M);
    // North for half of the step, then east.
    const corner = 11 * 420 * M + 210 * M;
    drive.report(corner, 210 * M, { corners: [corner, 0], heading: 90 });
    drive.report(corner, 630 * M, { heading: 90 }).drawFor(2_000);
    const east = drive.drawn.filter((f) => f.lng > 30 * M && f.lng < 600 * M);
    expect(east.length).toBeGreaterThan(20);
    expect(Math.min(...east.map((f) => f.heading))).toBeGreaterThan(75);
  });

  it("has a vehicle that comes into view move at once", () => {
    const drive = new Drive().report(0);
    for (let i = 1; i <= 10; i++) drive.report(i * 5 * M);
    const { motion } = drive;
    // Told of twice: where it was before the last step, and the step.
    const at = EPOCH + 11 * TICK;
    const now = 11 * TICK + 50;
    motion.begin({ at: at - TICK, from: at - TICK }, now);
    motion.report(1, 1, 0, 1, 0, 36, true);
    motion.begin({ at, from: at - TICK }, now);
    motion.report(1, 1, 5 * M, 1, 0, 36, false);
    const seen = [now + 60, now + 260].map((t) => {
      motion.advance(t);
      motion.locate(1);
      return motion.at[0] / M;
    });
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen[1] - seen[0]).toBeGreaterThan(1.5);
  });

  it("starts over when the reports come from another clock", () => {
    const { motion } = new Drive().report(0).report(5 * M);
    motion.begin({ at: 1000, from: 500 }, 1500);
    motion.report(0, 1, 10 * M, 0, 0, 36, false);
    let seen = 0;
    for (let now = 1500; now < 4000; now += 16) {
      motion.advance(now);
      motion.locate(0);
      expect(motion.at[0]).toBeGreaterThanOrEqual(seen);
      seen = motion.at[0];
    }
    expect(seen).toBe(10 * M);
  });

  it("times reports that carry no time by when they arrive", () => {
    const motion = new VehicleMotion();
    const steps: number[] = [];
    let last = 0;
    for (let now = 0; now < 12_000; now += 16) {
      if (now % 400 === 0) {
        motion.begin(undefined, now);
        motion.report(0, 1, (now / 100) * M, 0, 0, 36, false);
      }
      motion.advance(now);
      motion.locate(0);
      if (now > 3000) steps.push((motion.at[0] - last) / M);
      last = motion.at[0];
    }
    expect(Math.min(...steps.slice(1))).toBeGreaterThan(0.1);
    expect(Math.max(...steps.slice(1))).toBeLessThan(0.22);
  });
});
