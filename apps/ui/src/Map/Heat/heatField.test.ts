import { describe, expect, it } from "vitest";
import { STANDING_REASONS, type StandingReason } from "@moveet/shared-types";
import { MARK_PARKED } from "@/lib/conditions";
import { GroundFrame } from "./groundFrame";
import { blurAt, FADE_MS, HeatField, type HeatFilter } from "./heatField";

/** A square of about 10 km. */
const frame = new GroundFrame(
  [
    [10, 45],
    [10.127, 45.09],
  ],
  0
);

interface Spot {
  u: number;
  v: number;
  reason?: StandingReason;
}

function storeOf(spots: Spot[]) {
  const at = new Float64Array(2);
  return {
    spots,
    slots: spots.length,
    infoAt: () => ({}) as never,
    standing: Uint8Array.from(spots, ({ reason }) =>
      reason ? STANDING_REASONS.indexOf(reason) + 1 : 0
    ),
    motion: {
      at,
      locate(slot: number) {
        at[0] = frame.lat(spots[slot].v);
        at[1] = frame.lng(spots[slot].u);
        return true;
      },
    } as never,
  };
}

const everyone = (slots: number): HeatFilter => ({
  hidden: new Uint8Array(slots),
  mark: new Uint8Array(slots),
});

/** One whole step, looking at `part` vehicles at a time. */
function step(
  field: HeatField,
  store: ReturnType<typeof storeOf>,
  filter: HeatFilter,
  ms: number,
  part = Number.POSITIVE_INFINITY
) {
  field.begin(ms, store.slots);
  while (!field.collect(store, filter, part));
  field.finish();
}

/** All the heat there is, in vehicles standing on the ground for ever. */
const heatOf = (field: HeatField) => field.grid.reduce((a, b) => a + b, 0) / field.unit;

function stand(spots: Spot[], ms: number, every = 5000): HeatField {
  const field = new HeatField(frame);
  const store = storeOf(spots);
  for (let t = 0; t < ms; t += every) step(field, store, everyone(spots.length), every);
  return field;
}

/** Vehicles spread evenly, `side` by `side`. */
const spread = (side: number): Spot[] =>
  Array.from({ length: side * side }, (_, i) => ({
    u: ((i % side) + 0.5) / side,
    v: (Math.floor(i / side) + 0.5) / side,
  }));

describe("HeatField", () => {
  it("gets hotter the longer a vehicle stands, up to one vehicle's worth", () => {
    const spot = [{ u: 0.5, v: 0.5 }];
    const [short, long, forever] = [30_000, 300_000, 20 * FADE_MS].map((ms) =>
      heatOf(stand(spot, ms))
    );
    expect(long).toBeGreaterThan(5 * short);
    expect(forever).toBeCloseTo(1, 3);
  });

  it("adds the same heat in one long step as in many short ones", () => {
    const spot = [{ u: 0.5, v: 0.5 }];
    expect(heatOf(stand(spot, 200_000, 200_000))).toBeCloseTo(
      heatOf(stand(spot, 200_000, 1000)),
      4
    );
  });

  it("fades by simulated time, also over a time nobody watched", () => {
    const field = stand([{ u: 0.5, v: 0.5 }], 100_000);
    const before = heatOf(field);
    field.skip(FADE_MS);
    expect(heatOf(field) / before).toBeCloseTo(1 / Math.E, 4);
    field.skip(100 * FADE_MS);
    expect(heatOf(field)).toBe(0);
    expect(field.elapsed).toBe(0);
  });

  it("tells the texture how far to scale back when it does so itself", () => {
    const field = new HeatField(frame);
    const store = storeOf([{ u: 0.5, v: 0.5 }]);
    let texture = 0;
    for (let i = 0; i < 100; i++) {
      step(field, store, everyone(1), 20_000);
      texture = texture * field.takeFade() + field.count * field.weight;
      expect(field.unit).toBeLessThan(Math.E * 1.1);
    }
    expect(texture / field.unit).toBeCloseTo(heatOf(field), 4);
  });

  it("counts queues and red lights, but not vehicles at the kerb", () => {
    const reasons: StandingReason[] = ["signal", "queue", "no_route", "destination"];
    const counted = reasons.map((reason) => heatOf(stand([{ u: 0.5, v: 0.5, reason }], 5000)) > 0);
    expect(counted).toEqual([true, true, false, false]);
  });

  it("leaves out hidden and parked vehicles", () => {
    const field = new HeatField(frame);
    const filter = everyone(3);
    filter.hidden[0] = 1;
    filter.mark[1] = MARK_PARKED;
    step(field, storeOf(spread(2).slice(0, 3)), filter, 5000);
    expect(field.count).toBe(1);
  });

  it("draws the way driven, but no line to where a vehicle was moved to", () => {
    const field = new HeatField(frame);
    const store = storeOf([{ u: 0.5, v: 0.5 }]);
    step(field, store, everyone(1), 5000);
    store.spots[0].u = 0.51;
    step(field, store, everyone(1), 5000);
    expect(field.segments[0]).toBeCloseTo(0.5, 5);
    expect(field.segments[2]).toBeCloseTo(0.51, 5);
    store.spots[0].u = 0.9;
    step(field, store, everyone(1), 5000);
    expect(field.segments[0]).toBeCloseTo(0.9, 5);
  });

  it("is cold again after clear", () => {
    const field = stand(spread(4), 60_000);
    field.clear();
    expect(heatOf(field)).toBe(0);
    expect(field.blurred.every((heat) => heat === 0)).toBe(true);
  });
});

describe("the scale", () => {
  const SIGMA = 100;
  const MINUTES = 15 * 60_000;
  /** Heat per metre of road over the top of the scale, in the hottest cell. */
  function hottest(field: HeatField): number {
    field.top(SIGMA);
    return Math.max(...field.blurred) / field.topCell;
  }

  it("keeps traffic that is the same everywhere in the lower half", () => {
    expect(hottest(stand(spread(60), MINUTES))).toBeLessThan(0.5);
  });

  it("gives the hot end to a place clearly above the rest", () => {
    const jam = Array.from({ length: 200 }, () => ({ u: 0.7, v: 0.3 }));
    expect(hottest(stand([...spread(30), ...jam], MINUTES))).toBeGreaterThan(0.9);
  });

  it("does not make a hot spot of a handful of vehicles driving about", () => {
    const field = new HeatField(frame);
    const store = storeOf(spread(2));
    for (let t = 0; t < MINUTES; t += 5000) {
      step(field, store, everyone(4), 5000);
      // About 36 km/h.
      for (const spot of store.spots) spot.u = (spot.u + 0.005) % 1;
    }
    expect(hottest(field)).toBeLessThan(0.4);
  });

  it("looks the same for a small and a large fleet", () => {
    const fleet = (times: number) => {
      const jam = Array.from({ length: 40 * times }, () => ({ u: 0.7, v: 0.3 }));
      return stand([...Array(times).fill(spread(12)).flat(), ...jam], MINUTES);
    };
    expect(hottest(fleet(8)) / hottest(fleet(2))).toBeCloseTo(1, 1);
  });
});

describe("a step in parts", () => {
  it("adds up to the same heat, and shows nothing before it is whole", () => {
    const store = storeOf(spread(5));
    const whole = new HeatField(frame);
    const parts = new HeatField(frame);
    step(whole, store, everyone(25), 5000);

    parts.begin(5000, store.slots);
    expect(parts.collect(store, everyone(25), 10)).toBe(false);
    expect(parts.collect(store, everyone(25), 10)).toBe(false);
    expect(parts.isCollecting).toBe(true);
    expect(heatOf(parts)).toBe(0);
    expect(parts.collect(store, everyone(25), 10)).toBe(true);
    parts.finish();
    expect(parts.isCollecting).toBe(false);
    expect(parts.count).toBe(25);
    expect(parts.grid).toEqual(whole.grid);
    expect(parts.segments).toEqual(whole.segments);
  });

  it("is dropped, but not its time, when nobody saw the rest of it", () => {
    const store = storeOf(spread(5));
    const field = new HeatField(frame);
    step(field, store, everyone(25), 5000);
    const before = heatOf(field);
    field.begin(FADE_MS / 2, store.slots);
    field.collect(store, everyone(25), 10);
    field.skip(FADE_MS / 2);
    expect(field.isCollecting).toBe(false);
    expect(heatOf(field) / before).toBeCloseTo(Math.exp(-1), 4);
  });
});

describe("blurAt", () => {
  // Pixels are half as large on the ground with each zoom level.
  const metersPerPixel = (zoom: number) => 78_271 / 2 ** zoom;
  const at = (zoom: number) => blurAt(zoom, metersPerPixel(zoom));

  it("is wide for a city and narrow for a street", () => {
    expect(at(11)).toBeGreaterThan(200);
    expect(at(17)).toBeLessThan(20);
  });

  it("only ever gets narrower while zooming in, without a jump", () => {
    for (let zoom = 9; zoom < 20; zoom += 0.1) {
      expect(at(zoom + 0.1)).toBeLessThanOrEqual(at(zoom));
      expect(at(zoom + 0.1) / at(zoom)).toBeGreaterThan(0.9);
    }
  });

  it("does not go below the width of a street", () => {
    expect(at(22)).toBe(12);
  });
});
