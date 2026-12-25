import { afterEach, describe, expect, it, vi } from "vitest";
import { TrafficWorld, type WorldMap } from "../fixtures/trafficWorld";

vi.mock("../../utils/logger", async (original) => {
  const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { ...(await original<object>()), default: quiet, createLogger: () => quiet };
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** A 600 m road to a junction at `x` and 600 m beyond, crossed by a street. */
function crossing(control?: string): WorldMap {
  return {
    at: { w: [-600, 0], x: [0, 0], e: [600, 0], n: [0, 200], s: [0, -200] },
    ways: [[["w", "x", "e"], { highway: "primary" }], [["n", "x", "s"]]],
    tags: control ? { x: { highway: control } } : {},
  };
}
const THROUGH = ["w", "x", "e"];

function reasons(world: TrafficWorld): Record<string, string | undefined> {
  return Object.fromEntries(world.vehicles.getVehicles().map((v) => [v.id, v.standing]));
}

/** What a vehicle gives as its reasons while it stands, over `seconds`. */
function given(world: TrafficWorld, id: string, seconds: number): Set<string | undefined> {
  const seen = new Set<string | undefined>();
  world.run(seconds, () => {
    if ((world.vehicles.registry.get(id)?.speed ?? 1) < 0.5) seen.add(reasons(world)[id]);
  });
  return seen;
}

describe("why a vehicle stands still", () => {
  it("is the signal for all who queue at it, and nothing once they drive", () => {
    const world = new TrafficWorld(crossing("traffic_signals"));
    const approach = world.edge("w", "x");
    const isRed = () => {
      const [signal] = world.vehicles.getSignals().signals;
      const own = signal.approaches.find((a) => a.edgeId === approach.id);
      return signal.state[own?.phase as number] === "R";
    };
    while (isRed()) world.run(1);
    while (!isRed()) world.run(1);
    for (const [id, metres] of [
      ["first", 590],
      ["second", 583],
    ] as const) {
      world.add(id, THROUGH, metres);
    }
    world.run(15);
    expect(reasons(world)).toEqual({ first: "signal", second: "signal" });
    while (isRed()) world.run(1);
    world.run(8);
    expect(reasons(world)).toEqual({ first: undefined, second: undefined });
  });

  it("is the sign at a stop sign", () => {
    const world = new TrafficWorld({
      at: { ...crossing().at, sign: [0, -10] },
      ways: [[["w", "x", "e"], { highway: "primary" }], [["s", "sign", "x"]]],
      tags: { sign: { highway: "stop" } },
    });
    world.add("a", ["s", "sign", "x", "e"], 100);
    expect([...given(world, "a", 40)]).toEqual(["give_way"]);
  });

  it("is the closed road, and the queue for who comes behind", () => {
    const world = new TrafficWorld(crossing());
    vi.spyOn(world.network, "isClosed").mockImplementation((id) => id === world.edge("x", "e").id);
    world.add("first", THROUGH, 560);
    world.add("second", THROUGH, 540);
    world.run(40);
    expect(reasons(world)).toEqual({ first: "closure", second: "queue" });
  });

  it("is the destination on arrival", () => {
    const world = new TrafficWorld(crossing());
    const vehicle = world.add("a", ["w", "x"], 560);
    world.run(15);
    expect(vehicle.dwellUntil).toBeDefined();
    expect(reasons(world)).toEqual({ a: "destination" });
  });

  it("is that it has no route for a vehicle that waits for one", () => {
    const world = new TrafficWorld(crossing(), { config: { idleVehicles: "hold" } });
    world.vehicles.spawnVehicle("a", "a", "car");
    world.run(2);
    expect(reasons(world)).toEqual({ a: "no_route" });
  });

  it("is that it waits for a gap while it cannot join the traffic", () => {
    const world = new TrafficWorld(crossing());
    world.add("there", THROUGH, 300, "bus");
    vi.spyOn(world.network, "isClosed").mockImplementation((id) => id === world.edge("x", "e").id);
    for (let i = 0; i < 60; i++) world.add(`v${i}`, THROUGH, 595 - i * 7);
    world.run(1);
    expect(Object.values(reasons(world))).toContain("joining");
  });
});
