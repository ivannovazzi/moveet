import { describe, expect, it } from "vitest";
import { TrafficWorld, type WorldMap } from "../fixtures/trafficWorld";
import type { SignalDTO } from "../../types";

/** A primary road crossed by a residential street; the signal is on the junction. */
const CROSSING: WorldMap = {
  at: { w: [-200, 0], x: [0, 0], e: [200, 0], n: [0, 200], s: [0, -200] },
  ways: [[["w", "x", "e"], { highway: "primary" }], [["n", "x", "s"]]],
  tags: { x: { highway: "traffic_signals" } },
};

function onlySignal(world: TrafficWorld): SignalDTO {
  const { signals } = world.vehicles.getSignals();
  expect(signals).toHaveLength(1);
  return signals[0];
}

describe("signal plans", () => {
  it("gives the two roads of a crossing alternating greens, more to the main one", () => {
    const world = new TrafficWorld(CROSSING);
    const signal = onlySignal(world);
    expect(signal.phases).toHaveLength(2);
    const phaseOf = (from: string) =>
      signal.approaches.find((a) => a.edgeId === world.edge(from, "x").id)?.phase;
    expect(phaseOf("w")).toBe(phaseOf("e"));
    expect(phaseOf("n")).toBe(phaseOf("s"));
    expect(phaseOf("w")).not.toBe(phaseOf("n"));
    const main = signal.phases[phaseOf("w") as number];
    const cross = signal.phases[phaseOf("n") as number];
    expect(main.greenSeconds).toBeGreaterThan(cross.greenSeconds);
    expect(cross.greenSeconds).toBeGreaterThan(15);
  });

  it("never lets both roads go, and clears the junction in between", () => {
    const world = new TrafficWorld(CROSSING);
    const seen = new Set<string>();
    world.run(onlySignal(world).cycleSeconds, () => seen.add(onlySignal(world).state));
    expect([...seen].sort()).toEqual(["GR", "RG", "RR", "RY", "YR"]);
  });

  it("describes its state by the published plan", () => {
    const world = new TrafficWorld(CROSSING);
    world.run(200, () => {
      const { timeline } = world.vehicles.getSignals();
      const { state, phases, offsetSeconds, cycleSeconds } = onlySignal(world);
      const expected = phases.map(({ startSeconds, greenSeconds, amberSeconds }) => {
        const into =
          (((timeline / 1000 + offsetSeconds - startSeconds) % cycleSeconds) + cycleSeconds) %
          cycleSeconds;
        if (into < greenSeconds) return "G";
        return into < greenSeconds + amberSeconds ? "Y" : "R";
      });
      expect(state).toBe(expected.join(""));
    });
  });

  it("reports each change once", () => {
    const world = new TrafficWorld(CROSSING);
    const { id } = onlySignal(world);
    const shown = new Map<string, string>();
    expect(world.flow.signalChanges(shown)).toEqual([[id, onlySignal(world).state]]);
    let changes = 0;
    world.run(onlySignal(world).cycleSeconds, () => {
      const changed = world.flow.signalChanges(shown);
      if (changed.length > 0) expect(changed).toEqual([[id, onlySignal(world).state]]);
      changes += changed.length;
    });
    // Green, amber and all-red, for each of the two phases.
    expect(changes).toBe(6);
  });

  it("takes the offset from the seed", () => {
    const offset = (seed: number) => onlySignal(new TrafficWorld(CROSSING, { seed })).offsetSeconds;
    expect(offset(1)).toBe(offset(1));
    expect(offset(1)).not.toBe(offset(2));
  });

  it("controls a dual carriageway crossing as one junction, stopped at once", () => {
    // Two one-way carriageways 15 m apart, a signal where each meets the street.
    const world = new TrafficWorld({
      at: {
        w1: [-200, 0],
        a: [0, 0],
        e1: [200, 0],
        e2: [200, 15],
        b: [0, 15],
        w2: [-200, 15],
        n: [0, 200],
        s: [0, -200],
      },
      ways: [
        [["w1", "a", "e1"], { highway: "primary", oneway: "yes" }],
        [["e2", "b", "w2"], { highway: "primary", oneway: "yes" }],
        [["s", "a", "b", "n"]],
      ],
      tags: { a: { highway: "traffic_signals" }, b: { highway: "traffic_signals" } },
    });
    const held = onlySignal(world).approaches.map((a) => a.edgeId);
    const outside = [world.edge("w1", "a"), world.edge("e2", "b")];
    const street = [world.edge("s", "a"), world.edge("n", "b")];
    expect(held.sort()).toEqual([...outside, ...street].map((e) => e.id).sort());
  });

  it("holds only the traffic heading for the junction at a stop line before it", () => {
    const world = new TrafficWorld({
      at: { w: [-200, 0], line: [-15, 0], x: [0, 0], e: [200, 0], n: [0, 200], s: [0, -200] },
      ways: [[["w", "line", "x", "e"]], [["n", "x", "s"]]],
      tags: { line: { highway: "traffic_signals" } },
    });
    expect(onlySignal(world).approaches.map((a) => a.edgeId)).toEqual([world.edge("w", "line").id]);
  });

  it("gives a crossing for pedestrians between junctions a mostly green signal", () => {
    const world = new TrafficWorld({
      at: { w: [-200, 0], x: [0, 0], e: [200, 0] },
      ways: [[["w", "x", "e"]]],
      tags: { x: { highway: "traffic_signals" } },
    });
    const { phases, cycleSeconds, approaches } = onlySignal(world);
    expect(approaches).toHaveLength(2);
    expect(phases).toHaveLength(1);
    expect(phases[0].greenSeconds / cycleSeconds).toBeGreaterThan(0.5);
  });

  it("has none in the simple model", () => {
    const world = new TrafficWorld(CROSSING, { config: { trafficModel: "simple" } });
    expect(world.vehicles.getSignals()).toMatchObject({ model: "simple", signals: [] });
  });
});

describe("which edges a control faces", () => {
  const control = (tags: Record<string, unknown>) => {
    const world = new TrafficWorld({ ...CROSSING, tags: { x: tags } });
    return ["w", "e", "n", "s"].map((from) => world.edge(from, "x").control);
  };

  it("is every arriving one unless a direction is tagged", () => {
    expect(control({ highway: "traffic_signals" })).toEqual(Array(4).fill("signal"));
    expect(control({ highway: "give_way" })).toEqual(Array(4).fill("give_way"));
  });

  it("follows the direction of the way it is on", () => {
    // Both ways are drawn w-x-e and n-x-s: forward faces who comes from w and n.
    expect(control({ highway: "stop", direction: "forward" })).toEqual([
      "stop",
      undefined,
      "stop",
      undefined,
    ]);
    expect(control({ highway: "stop", direction: "backward" })).toEqual([
      undefined,
      "stop",
      undefined,
      "stop",
    ]);
  });
});
