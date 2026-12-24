import { mulberry32 } from "../../utils/rng";
import { restriction } from "./turnGrid";

/**
 * A seeded street network for comparing A* implementations: a lattice of blocks
 * with every feature the search has a rule for (road classes, one-ways, signals
 * and other controls, bad surfaces, impassable roads, turn restrictions, bends,
 * dead ends, a road that can be left by but not entered).
 */
export function randomNetwork(seed: number, size: number): Record<string, unknown>[] {
  const { next: random } = mulberry32(seed);
  const chance = (p: number) => random() < p;
  const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
  const STEP = 0.002;

  const positions = Array.from({ length: size * size }, (_, i): [number, number] => {
    const jitter = () => (random() - 0.5) * STEP * 0.8;
    return [-1.3 + Math.floor(i / size) * STEP + jitter(), 36.8 + (i % size) * STEP + jitter()];
  });
  const at = (row: number, col: number) => positions[row * size + col];

  const features: Record<string, unknown>[] = [];
  const waysAt = new Map<[number, number], number[]>();
  let id = 1000;
  const way = (a: [number, number], b: [number, number]) => {
    const middle: [number, number][] = [];
    if (chance(0.3)) middle.push([(a[0] + b[0]) / 2 + STEP * 0.1, (a[1] + b[1]) / 2]);
    const properties: Record<string, unknown> = {
      "@id": ++id,
      highway: pick([
        "motorway",
        "primary",
        "tertiary",
        "residential",
        "unclassified",
        "living_street",
      ]),
    };
    if (chance(0.15)) properties.oneway = pick(["yes", "-1"]);
    if (chance(0.2)) properties.surface = "unpaved";
    if (chance(0.05)) properties.smoothness = "impassable";
    else if (chance(0.2)) properties.smoothness = pick(["bad", "good"]);
    features.push({
      type: "Feature",
      properties,
      geometry: { type: "LineString", coordinates: [a, ...middle, b].map(([y, x]) => [x, y]) },
    });
    for (const end of [a, b]) waysAt.set(end, [...(waysAt.get(end) ?? []), id]);
  };

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (col + 1 < size && !chance(0.08)) way(at(row, col), at(row, col + 1));
      if (row + 1 < size && !chance(0.08)) way(at(row, col), at(row + 1, col));
      if (chance(0.1)) {
        way(at(row, col), [at(row, col)[0] + STEP * 0.3, at(row, col)[1] + STEP * 0.3]);
      }
    }
  }
  for (const position of positions) {
    const ways = waysAt.get(position) ?? [];
    if (chance(0.25)) {
      features.push({
        type: "Feature",
        properties: { highway: pick(["traffic_signals", "stop", "give_way", "crossing"]) },
        geometry: { type: "Point", coordinates: [position[1], position[0]] },
      });
    }
    if (ways.length > 2 && chance(0.4)) {
      const value = pick(["no_left_turn", "no_u_turn", "only_straight_on", "no_straight_on"]);
      features.push(restriction(value, pick(ways), position, pick(ways)));
    }
  }
  // Reachable from the lattice but with no way back.
  const exit: [number, number] = [-1.31, 36.79];
  features.push({
    type: "Feature",
    properties: { "@id": ++id, highway: "residential", oneway: "yes" },
    geometry: {
      type: "LineString",
      coordinates: [at(0, 0), exit, [exit[0] - STEP, exit[1]]].map(([y, x]) => [x, y]),
    },
  });
  return features;
}

/**
 * A chain of flat diamonds along the equator: `links` times, the road splits and
 * passes north and south of the axis. The two ways round are mirror images, with
 * bends too slight to cost anything, so they take exactly the same time and a
 * trip along the whole chain has 2^links equally cheap routes. Only tie-breaking
 * decides between them, and ways come in a seeded order so that it cannot be
 * right by accident.
 */
export function tiedNetwork(seed: number, links: number): Record<string, unknown>[] {
  const { next: random } = mulberry32(seed);
  const WIDTH = 0.002;
  const features: Record<string, unknown>[] = [];
  for (let i = 0; i < links; i++) {
    const [west, middle, east] = [i, i + 0.5, i + 1].map((x) => 36.8 + x * WIDTH);
    for (const lat of [WIDTH / 20, -WIDTH / 20]) {
      for (const coordinates of [
        [
          [west, 0],
          [middle, lat],
        ],
        [
          [middle, lat],
          [east, 0],
        ],
      ]) {
        features.push({
          type: "Feature",
          properties: { "@id": 5000 + features.length, highway: "residential" },
          geometry: { type: "LineString", coordinates },
        });
      }
    }
  }
  return features
    .map((feature) => ({ feature, order: random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ feature }) => feature);
}
