import { describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { RoadNetwork } from "../modules/RoadNetwork";
import type { Edge } from "../types";
import { projectOntoSegment } from "../utils/helpers";
import { mulberry32 } from "../utils/rng";
import { randomNetwork } from "./fixtures/randomNetwork";

const REACH_KM = 0.25;

function load(features: Record<string, unknown>[]): RoadNetwork {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nearest-edge-"));
  const file = path.join(dir, "map.geojson");
  fs.writeFileSync(file, JSON.stringify({ type: "FeatureCollection", features }));
  const network = new RoadNetwork(file);
  fs.rmSync(dir, { recursive: true });
  return network;
}

const line = (id: string, coordinates: [number, number][]) => ({
  type: "Feature",
  properties: { id, highway: "tertiary" },
  geometry: { type: "LineString", coordinates },
});

describe("findNearestEdge", () => {
  it("agrees with a search through every edge", () => {
    const features = randomNetwork(7, 12);
    // Roads far longer than a cell of the index, crossing the whole map.
    features.push(
      line("long", [
        [36.795, -1.306],
        [36.83, -1.272],
      ])
    );
    const network = load(features);
    const edges = (network as unknown as { edges: Map<string, Edge> }).edges;
    const { next } = mulberry32(3);

    let found = 0;
    for (let i = 0; i < 400; i++) {
      const position: [number, number] = [-1.31 + next() * 0.045, 36.79 + next() * 0.045];
      let nearest = Infinity;
      for (const { start, end } of edges.values()) {
        const { km } = projectOntoSegment(position, start.coordinates, end.coordinates);
        nearest = Math.min(nearest, km);
      }
      const result = network.findNearestEdge(position, REACH_KM);
      if (nearest > REACH_KM) {
        expect(result).toBeNull();
      } else {
        found++;
        expect(result?.km).toBeCloseTo(nearest, 9);
      }
    }
    expect(found).toBeGreaterThan(100);
    expect(found).toBeLessThan(400);
  });

  it("finds a road whose ends are both far away", () => {
    const network = load([
      line("bridge", [
        [36.8, -1.3],
        [36.9, -1.3],
      ]),
    ]);
    const result = network.findNearestEdge([-1.3009, 36.85], REACH_KM);
    expect(result?.position[0]).toBeCloseTo(-1.3, 6);
    expect(result?.position[1]).toBeCloseTo(36.85, 6);
    expect(result?.km).toBeCloseTo(0.0995, 3);
    expect(network.findNearestEdge([-1.31, 36.85], REACH_KM)).toBeNull();
  });
});
