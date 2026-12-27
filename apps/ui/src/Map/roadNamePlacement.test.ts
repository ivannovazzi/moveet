import { describe, expect, it } from "vitest";
import { placeOnRoad, uprightAngle } from "./roadNamePlacement";

/** Close to the equator a degree is about 111 km both ways. */
const M = 1 / 111_320;

describe("uprightAngle", () => {
  it("never leaves a name upside down, whichever way the map is turned", () => {
    for (let bearing = -180; bearing <= 180; bearing += 15) {
      for (let along = -180; along <= 180; along += 15) {
        const angle = uprightAngle(along, bearing);
        expect(Math.abs(angle)).toBeLessThanOrEqual(90);
        // Still on the road: the direction it has on screen, or its opposite.
        expect(Math.abs(Math.round(angle - along - bearing)) % 180).toBe(0);
      }
    }
  });

  it("runs flatter with the road on a map that leans back", () => {
    expect(uprightAngle(45, 0, 60)).toBeCloseTo((Math.atan(0.5) * 180) / Math.PI, 5);
    // Across the view nothing is foreshortened, and straight away still reads upright.
    expect(uprightAngle(0, 0, 60)).toBeCloseTo(0, 5);
    expect(Math.abs(uprightAngle(90, 0, 60))).toBeCloseTo(90, 5);
  });
});

describe("placeOnRoad", () => {
  const street = (...metres: [number, number][]) =>
    metres.map(([x, y]) => [x * M, y * M] as [number, number]);

  it("puts the name on the road, not beside it", () => {
    // Around three sides of a square: the average of its points lies on none.
    const spot = placeOnRoad([street([0, 400], [0, 0], [400, 0], [400, 400])], 100);
    expect(spot?.position[0] / M).toBeCloseTo(200, 0);
    expect(spot?.position[1] / M).toBeCloseTo(0, 0);
    expect(spot?.angle).toBeCloseTo(0, 5);
  });

  it("moves along the road past a bend", () => {
    const spot = placeOnRoad([street([0, 0], [300, 0]), street([300, 0], [300, 300])], 100);
    expect(spot?.angle).not.toBeNull();
    const [x, y] = spot?.position.map((degrees) => degrees / M) ?? [];
    expect(Math.min(Math.abs(x - 300), Math.abs(y))).toBeLessThan(1);
  });

  it("writes upright where no stretch has room", () => {
    const spot = placeOnRoad([street([0, 0], [60, 0])], 100);
    expect(spot?.angle).toBeNull();
    expect(spot?.position[0] / M).toBeCloseTo(30, 0);
    expect(placeOnRoad([], 100)).toBeNull();
  });
});
