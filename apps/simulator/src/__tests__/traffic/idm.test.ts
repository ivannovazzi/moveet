import { describe, expect, it } from "vitest";
import { brakeTo, idmAcceleration, type DriverParams } from "../../modules/traffic/idm";

const DRIVER: DriverParams = { accel: 1.5, decel: 2.5, minGap: 2, headway: 1.2 };

function follow(desired: number, gap: number, leader: (t: number) => number, seconds: number) {
  const dt = 0.5;
  let speed = 0;
  let smallest = gap;
  for (let t = 0; t < seconds; t += dt) {
    const lead = leader(t);
    speed = Math.max(0, speed + idmAcceleration(speed, desired, gap, lead, DRIVER) * dt);
    gap += (lead - speed) * dt;
    smallest = Math.min(smallest, gap);
  }
  return { speed, gap, smallest };
}

describe("IDM", () => {
  it("reaches the desired speed on a free road and does not overshoot it", () => {
    let speed = 0;
    for (let i = 0; i < 120; i++) {
      speed += idmAcceleration(speed, 15, Infinity, 0, DRIVER) * 0.5;
      expect(speed).toBeLessThanOrEqual(15.001);
    }
    expect(speed).toBeGreaterThan(14.5);
  });

  it("brakes no harder than comfortable when the desired speed drops", () => {
    const accel = idmAcceleration(20, 10, Infinity, 0, DRIVER);
    expect(accel).toBeLessThan(0);
    expect(accel).toBeGreaterThanOrEqual(-DRIVER.decel);
  });

  it("settles at the time gap behind a slower leader", () => {
    const { speed, gap } = follow(20, 40, () => 10, 300);
    expect(speed).toBeCloseTo(10, 1);
    expect(gap).toBeCloseTo(DRIVER.minGap + 10 * DRIVER.headway, 0);
  });

  it("stops the standing distance behind a leader that brakes to a halt", () => {
    const { speed, gap, smallest } = follow(
      15,
      30,
      (t) => Math.min(15, Math.max(0, 15 - 3 * (t - 40))),
      120
    );
    expect(speed).toBeLessThan(0.05);
    expect(gap).toBeGreaterThan(1.5);
    expect(gap).toBeLessThan(3);
    expect(smallest).toBeGreaterThan(1);
  });
});

describe("brakeTo", () => {
  it.each([0.1, 0.5, 1])("reaches the target speed at the target distance (dt %s)", (dt) => {
    for (const target of [0, 5]) {
      let distance = 80;
      let speed = 20;
      while (distance > 0.01 && speed > 1e-3) {
        const next = Math.min(speed, brakeTo(distance, target, 2.5, dt));
        expect(speed - next).toBeLessThanOrEqual(2.5 * dt + 1e-9);
        speed = next;
        distance -= speed * dt;
      }
      expect(distance).toBeGreaterThanOrEqual(-target * dt - 0.01);
      expect(speed).toBeLessThan(target + 2.5 * dt);
    }
  });

  it("never asks for less than the target speed", () => {
    // The point is passed within the step: going slower would gain nothing.
    expect(brakeTo(0.1, 5, 2.5, 1)).toBe(5);
  });

  it("never steps past a point to stop at", () => {
    for (const distance of [0, 0.01, 0.3, 2, 50]) {
      expect(brakeTo(distance, 0, 2.5, 1)).toBeLessThanOrEqual(distance + 1e-9);
    }
  });
});
