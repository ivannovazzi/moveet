import { afterEach, describe, expect, it } from "vitest";
import type { Incident } from "../types";
import { TrafficWorld, type Way } from "./fixtures/trafficWorld";

const GRID: Record<string, [number, number]> = {};
for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) GRID[`g${x}${y}`] = [x * 200, y * 200];
const STREETS: Way[] = [0, 1, 2, 3, 4].flatMap((i): Way[] => [
  [[0, 1, 2, 3, 4].map((j) => `g${j}${i}`)],
  [[0, 1, 2, 3, 4].map((j) => `g${i}${j}`)],
]);

describe("pockets behind a closed road", () => {
  let world: TrafficWorld;
  afterEach(() => world.network.clearIncidentEdges());

  const build = (at: Record<string, [number, number]>, ways: Way[]) => {
    world = new TrafficWorld({ at: { ...GRID, ...at }, ways: [...STREETS, ...ways] });
  };
  const close = (...roads: [string, string][]) =>
    world.network.setIncidentEdges(new Map(roads.map(([a, b]) => [world.edge(a, b).id, 0])));
  const names = (at: Record<string, unknown>, has: (name: string) => boolean) =>
    Object.keys(at).filter(has).sort();
  const nodeOf = (name: string, next: string) => world.edge(name, next).start;

  const BYPASS = {
    a: [100, -100],
    b: [300, -100],
    c: [500, -100],
    d: [700, -100],
  } as Record<string, [number, number]>;
  const NEXT: Record<string, string> = { a: "b", b: "c", c: "d", d: "g40", g00: "a", g40: "g30" };

  it("are the one-way road up to the closure and the one after it", () => {
    build(BYPASS, [[["g00", "a", "b", "c", "d", "g40"], { oneway: "yes" }]]);
    close(["b", "c"]);
    const stuck = names(NEXT, (name) => world.network.hasNoWayOut(nodeOf(name, NEXT[name])));
    const cutOff = names(NEXT, (name) => world.network.isCutOffByClosure(nodeOf(name, NEXT[name])));
    expect(stuck).toEqual(["a", "b"]);
    expect(cutOff).toEqual(["a", "b", "c", "d"]);
  });

  it("end when the road opens", () => {
    build(BYPASS, [[["g00", "a", "b", "c", "d", "g40"], { oneway: "yes" }]]);
    close(["b", "c"]);
    expect(world.network.hasNoWayOut(nodeOf("a", "b"))).toBe(true);
    world.network.clearIncidentEdges();
    expect(world.network.hasNoWayOut(nodeOf("a", "b"))).toBe(false);
  });

  it("do not arise where a side road leads away", () => {
    build(BYPASS, [[["g00", "a", "b", "c", "d", "g40"], { oneway: "yes" }], [["b", "g20"]]]);
    close(["b", "c"]);
    expect(names(NEXT, (name) => world.network.hasNoWayOut(nodeOf(name, NEXT[name])))).toEqual([]);
  });

  it("do not arise from a road that is only slow", () => {
    build(BYPASS, [[["g00", "a", "b", "c", "d", "g40"], { oneway: "yes" }]]);
    world.network.setIncidentEdges(new Map([[world.edge("b", "c").id, 0.3]]));
    expect(world.network.isCutOffByClosure(nodeOf("a", "b"))).toBe(false);
  });

  it("send a vehicle on a two-way road back before one", () => {
    build({ x: [-200, 0], y: [-400, 0], z: [-600, 0] }, [[["g00", "x", "y", "z"]]]);
    close(["x", "y"], ["y", "x"]);
    const edgeIds = [world.edge("x", "y").id, world.edge("y", "x").id];
    world.vehicles.handleIncidentCreated({ id: "closed", edgeIds } as Incident);
    const vehicle = world.add("v", ["g00", "x"], 10);
    const next = world.vehicles.routeManager.getNextEdge(vehicle, world.edge("g00", "x"));
    expect(next === world.edge("x", "g00")).toBe(true);
  });
});
