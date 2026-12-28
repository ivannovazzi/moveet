import path from "path";
import { describe, expect, it } from "vitest";
import { DEFAULT_LANDMARK_COUNT } from "../../modules/pathfinding/landmarks";
import { mulberry32 } from "../../utils/rng";
import { buildGraph, createRouteKernel } from "../../workers/pathfinding-worker";

/**
 * Landmarks only steer the search: with another count of them it looks at fewer
 * or more roads and must still find the same routes. Checked on the bundled demo
 * map, edge for edge. (Where two routes cost exactly the same, another count
 * could in principle settle on the other one; none of these requests does.)
 */
const MAP = path.join(__dirname, "..", "..", "..", "assets", "default-map", "network.geojson");
const REQUESTS = 1_500;

describe("the number of landmarks", () => {
  // Thousands of searches, which take seconds on a busy CI runner.
  it("changes the work of a search, not its route", { timeout: 30_000 }, () => {
    const load = (landmarks: number) => {
      const nodes = buildGraph(MAP, landmarks);
      const kernel = createRouteKernel(nodes, "blood", (reason) => {
        throw new Error(reason);
      });
      return { ids: [...nodes.keys()], kernel, expanded: 0 };
    };
    const reference = load(DEFAULT_LANDMARK_COUNT);
    const others = [0, 4].map(load);
    const { next } = mulberry32(8);
    const pick = () => reference.ids[Math.floor(next() * reference.ids.length)];

    let found = 0;
    for (let i = 0; i < REQUESTS; i++) {
      const [start, end] = [pick(), pick()];
      const plain = reference.kernel.findRoute(start, end);
      reference.expanded += reference.kernel.expanded;
      // Every other request again, with trouble on the way it just took.
      const incidents: Record<string, number> = {};
      if (plain && i % 2 === 0) {
        plain.edgeIds.forEach((id, k) => {
          if (k % 9 === 4) incidents[id] = k % 2 === 0 ? 0 : 0.3;
        });
      }
      const detour = reference.kernel.findRoute(start, end, incidents);
      for (const other of others) {
        expect(other.kernel.findRoute(start, end)).toEqual(plain);
        other.expanded += other.kernel.expanded;
        expect(other.kernel.findRoute(start, end, incidents)).toEqual(detour);
      }
      if (plain) found++;
    }

    expect(found).toBeGreaterThan(REQUESTS / 2);
    const [none, four] = others;
    expect(four.expanded).toBeLessThan(none.expanded);
    expect(reference.expanded).toBeLessThan(four.expanded);
  });
});
