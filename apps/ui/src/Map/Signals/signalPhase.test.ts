import { describe, expect, it } from "vitest";
import type { SignalDTO } from "@moveet/shared-types";
import { commonCycle, SIGNAL_PHASE_GLSL, signalTiming } from "./signalPhase";

/** The shader's own code, run as JavaScript: it only uses what the two share. */
const shader = new Function(
  `const mod = (a, b) => a - b * Math.floor(a / b);
  ${SIGNAL_PHASE_GLSL.replace(/^float (\w+\()/gm, "function $1").replace(/float /g, "")}
  return { signalInto, signalLamp, signalLeft };`
)() as Record<"signalInto" | "signalLamp" | "signalLeft", (...values: number[]) => number>;

const signal = (offsetSeconds: number, cycleSeconds: number, phases: number[][]): SignalDTO => ({
  id: "s1",
  position: [45.7, 9.67],
  state: "",
  cycleSeconds,
  offsetSeconds,
  phases: phases.map(([startSeconds, greenSeconds, amberSeconds]) => ({
    startSeconds,
    greenSeconds,
    amberSeconds,
  })),
  approaches: [],
});

/** What the ring shows at a simulated timestamp, as the layer works it out. */
function ringAt(plan: SignalDTO, timeline: number, wrap = 180): [lamp: string, left: number] {
  const [shift, cycle, green, amber] = signalTiming(plan);
  const into = shader.signalInto((timeline / 1000) % wrap, shift, cycle);
  return [
    "RYG"[shader.signalLamp(into, green, amber)],
    shader.signalLeft(into, cycle, green, amber),
  ];
}

describe("the state of a signal", () => {
  // Main road 0-49 green, to 53 amber; all red to 55; cross street to 88; all red to 90.
  const crossing = signal(0, 90, [
    [0, 49, 4],
    [55, 30, 3],
  ]);

  it.each([
    [0, "G", 1],
    [24.5, "G", 0.5],
    [49, "Y", 1],
    [51, "Y", 0.5],
    [53, "R", 1],
    // Cross street green, and then nobody: still the same red.
    [71.5, "R", 0.5],
    [89, "R", 1 / 37],
    [90, "G", 1],
  ])("is right %d s into the cycle of the main road", (seconds, lamp, left) => {
    const shown = ringAt(crossing, seconds * 1000);
    expect(shown[0]).toBe(lamp);
    expect(shown[1]).toBeCloseTo(left);
  });

  it("is right for a signal with one phase, shifted by its offset", () => {
    const pedestrian = signal(59.5, 60, [[0, 39, 3]]);
    expect(ringAt(pedestrian, 500)).toEqual(["G", 1]);
    expect(ringAt(pedestrian, 40_500)[0]).toBe("Y");
    expect(ringAt(pedestrian, 51_500)).toEqual(["R", 0.5]);
  });

  // Answers of `GET /traffic/signals`, just before and just after each change.
  const recorded: [SignalDTO, [timeline: number, state: string][]][] = [
    [
      signal(76.58032839719539, 90, [
        [0, 49, 4],
        [55, 30, 3],
      ]),
      [
        [1798410883062, "RR"],
        [1798410883562, "GR"],
        [1798410932062, "GR"],
        [1798410932562, "YR"],
        [1798410936062, "YR"],
        [1798410936562, "RR"],
      ],
    ],
    [
      signal(59.56226197386771, 60, [[0, 39, 3]]),
      [
        [1798410879062, "G"],
        [1798410879562, "Y"],
        [1798410882062, "Y"],
        [1798410882562, "R"],
        [1798410900062, "R"],
        [1798410900562, "G"],
      ],
    ],
    [
      signal(58.46701022762595, 90, [[0, 51, 4]]),
      [
        [1798410862062, "G"],
        [1798410862562, "Y"],
        [1798410866062, "Y"],
        [1798410866562, "R"],
        [1798410901062, "R"],
        [1798410901562, "G"],
      ],
    ],
  ];

  it("is what the simulator said, on either side of every change", () => {
    for (const [plan, answers] of recorded) {
      for (const [timeline, state] of answers) {
        const [lamp, left] = ringAt(plan, timeline);
        expect(`${timeline} ${lamp}`).toBe(`${timeline} ${state[0]}`);
        expect(left).toBeGreaterThan(0);
        expect(left).toBeLessThanOrEqual(1);
      }
    }
  });

  it("agrees with the plan at the timestamps a simulator really has", () => {
    const start = 1_798_410_561_562;
    const plan = signal(76.58032839719539, 90, [
      [0, 49, 4],
      [55, 30, 3],
    ]);
    for (let s = 0; s < 400; s += 0.7) {
      const timeline = start + s * 1000;
      // `signalColor` in the simulator.
      const into = (timeline / 1000 + plan.offsetSeconds) % 90;
      expect(ringAt(plan, timeline)[0]).toBe(into < 49 ? "G" : into < 53 ? "Y" : "R");
    }
  });
});

it("starts over when all the cycles do", () => {
  const timing = (cycle: number) => signalTiming(signal(0, cycle, [[0, 30, 3]]));
  expect(commonCycle([timing(90), timing(60), timing(90)])).toBe(180);
  expect(commonCycle([timing(90)])).toBe(90);
  expect(commonCycle([])).toBe(1);
});
