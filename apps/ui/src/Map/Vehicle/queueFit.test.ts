import { describe, expect, it } from "vitest";
import { QueueFit, type QueueSource } from "./queueFit";

const M = 1 / 111_320;
const CAR = 4.5;

/** Vehicles given as metres east and north, and a compass heading. */
function fleet(...vehicles: [east: number, north: number, heading: number][]): QueueSource {
  return {
    slots: vehicles.length,
    roadLng: Float64Array.from(vehicles, ([east]) => east * M),
    roadLat: Float64Array.from(vehicles, ([, north]) => north * M),
    roadHeading: Float64Array.from(vehicles, ([, , heading]) => heading),
    bumper: new Float32Array(vehicles.length),
  };
}
function scales(source: QueueSource, wanted: number, least = 1): number[] {
  const fit = new QueueFit();
  const slots = Array.from({ length: source.slots }, (_, i) => i);
  fit.begin(source, slots, CAR * wanted);
  fit.measure(slots.length, () => CAR);
  return slots.map((slot) => fit.scale(slot, wanted, least));
}

describe("QueueFit", () => {
  it("draws the vehicles of a queue no longer than the room between them", () => {
    // Northbound, front bumpers 7 m apart.
    const source = fleet([0, 0, 0], [0, -7, 0], [0, -14, 0]);
    const [first, second, last] = scales(source, 4);
    expect(first * CAR).toBeLessThan(7);
    expect(second * CAR).toBeLessThan(7);
    // Nothing behind the last one.
    expect(last).toBe(4);
  });

  it("measures from bumper to bumper where vehicles are placed by their middle", () => {
    // The one behind is a bus, whose middle is further back.
    const source = { ...fleet([0, 0, 0], [0, -10.75, 0]), bumper: Float32Array.of(2.25, 6) };
    expect(scales(source, 4)[0] * CAR).toBeCloseTo(7 * 0.88, 4);
  });

  it("never goes under true scale, nor under what can be seen", () => {
    const tight = fleet([0, 0, 0], [0, -4, 0]);
    expect(scales(tight, 4)[0]).toBe(1);
    expect(scales(tight, 4, 2)[0]).toBe(2);
  });

  it("leaves other lanes and the opposite way out of it", () => {
    expect(scales(fleet([0, 0, 0], [3.2, -7, 0]), 4)).toEqual([4, 4]);
    expect(scales(fleet([0, 0, 0], [0, -7, 180]), 4)[0]).toBe(4);
  });

  it("goes to a new size over several frames, and not at once", () => {
    const fit = new QueueFit();
    const apart = fleet([0, 0, 0], [0, -60, 0]);
    fit.begin(apart, [0, 1], 20);
    fit.measure(2, () => CAR);
    expect(fit.scale(0, 4, 1)).toBe(4);
    fit.begin(fleet([0, 0, 0], [0, -7, 0]), [0, 1], 20);
    fit.measure(2, () => CAR);
    const next = fit.scale(0, 4, 1);
    expect(next).toBeLessThan(4);
    expect(next).toBeGreaterThan(3);
    let settled = next;
    for (let i = 0; i < 80; i++) settled = fit.scale(0, 4, 1);
    expect(settled * CAR).toBeLessThan(7);
  });

  it("takes a large fleet a few vehicles at a time", () => {
    const fit = new QueueFit();
    fit.begin(fleet([0, 0, 0], [0, -7, 0], [0, -14, 0]), [0, 1, 2], 20);
    fit.measure(1, () => CAR);
    expect(fit.isMeasuring).toBe(true);
    expect(fit.scale(0, 4, 1) * CAR).toBeLessThan(7);
    expect(fit.scale(1, 4, 1)).toBe(4);
    fit.measure(5, () => CAR);
    expect(fit.isMeasuring).toBe(false);
  });
});
