import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { HIGHWAY_CLASSES, NODE_BITS, NODE_MASK } from "../../modules/pathfinding/roadTables";
import { RoadNetwork } from "../../modules/RoadNetwork";
import type { Edge, Node } from "../../types";
import { randomNetwork } from "../fixtures/randomNetwork";
import { writeTmpNetwork } from "../fixtures/turnGrid";
import { roadTablesOf } from "../fixtures/workerGraph";

const integration = path.join(__dirname, "..", "fixtures", "integration-network.geojson");

function withNetwork(features: Record<string, unknown>[], check: (network: RoadNetwork) => void) {
  const file = writeTmpNetwork(features);
  try {
    check(new RoadNetwork(file, { driveSide: "left", landmarkCount: 4 }));
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** Every number in the tables, checked against the graph they were written from. */
function expectFaithful(network: RoadNetwork): void {
  const roads = roadTablesOf(network);
  const nodes: Node[] = [...network["nodes"].values()];
  const engine = network["pathfinding"];
  const edges = Array.from({ length: network.edgeCount }, (_, i): Edge => network.edgeAt(i)!);
  expect(roads.nodeCount).toBe(nodes.length);
  expect(roads.edgeCount).toBe(edges.length);

  nodes.forEach((node, n) => {
    expect([...roads.position.subarray(n * 2, n * 2 + 2)]).toEqual(node.coordinates);
    expect(edges.slice(roads.firstEdge[n], roads.firstEdge[n + 1])).toEqual(node.connections);
  });
  edges.forEach((edge, e) => {
    expect(nodes[roads.edgeFrom[e]]).toBe(edge.start);
    expect(nodes[roads.edgeEnd[e] & NODE_MASK]).toBe(edge.end);
    expect(HIGHWAY_CLASSES[roads.edgeEnd[e] >>> NODE_BITS]).toBe(edge.highway);
    expect(roads.edgeDistance[e]).toBe(edge.distance);
    expect(roads.freeFlow[e]).toBe(edge.freeFlowSpeed);
    expect(roads.nodeDelay[e]).toBe(edge.nodeDelayH ?? 0);
    expect(roads.baseCost[e]).toBe(engine["edgeBaseCost"].get(edge.id));

    const turns = [...roads.turnTo.keys()].slice(roads.firstTurn[e], roads.firstTurn[e + 1]);
    for (const t of turns) {
      const onto = edges[roads.turnTo[t]];
      expect(onto.start).toBe(edge.end);
      expect(engine.bans.get(edge.id)?.has(onto.id) ?? false).toBe(false);
      expect(roads.turnCost[t]).toBe(network.turnCostHours(edge, onto));
    }
  });
}

describe("the road tables", () => {
  it("say what the graph says, on a real map", () => {
    expectFaithful(new RoadNetwork(integration, { landmarkCount: 4 }));
  });

  it("and on a random one with turn bans", () => {
    withNetwork(randomNetwork(3, 6), (network) => {
      expect(network.getTurnBans().size).toBeGreaterThan(0);
      expectFaithful(network);
    });
  });

  it("are written once and kept", () => {
    const network = new RoadNetwork(integration);
    expect(roadTablesOf(network)).toBe(roadTablesOf(network));
  });
});

describe("requests by number", () => {
  it("finds no route for a node that is not on the map", async () => {
    const network = new RoadNetwork(integration);
    const node = network.findNearestNode([0, 0]);
    const elsewhere = { ...node, id: "elsewhere" };
    await expect(network.findRouteAsync(node, elsewhere)).resolves.toBeNull();
    await expect(network.findRouteAsync(elsewhere, node)).resolves.toBeNull();
    await network.shutdownWorkers();
  });

  it("puts an incident on every parallel road with its id", () => {
    const line = (id: number, highway: string) => ({
      type: "Feature",
      properties: { "@id": id, highway },
      geometry: {
        type: "LineString",
        coordinates: [
          [36.8, -1.3],
          [36.801, -1.3],
        ],
      },
    });
    withNetwork([line(1, "primary"), line(2, "residential")], (network) => {
      const edges = Array.from({ length: network.edgeCount }, (_, i) => network.edgeAt(i)!);
      const twins = [...edges.keys()].filter((e) => edges[e].id === edges[0].id);
      network.setIncidentEdges(
        new Map([
          [edges[0].id, 0.5],
          ["gone-gone", 0],
        ])
      );
      const incidents = network["incidentsForRequest"]()!;
      expect(twins.length).toBeGreaterThan(1);
      expect([...incidents.edges]).toEqual(twins);
      expect([...incidents.factors]).toEqual(twins.map(() => 0.5));
    });
  });
});
