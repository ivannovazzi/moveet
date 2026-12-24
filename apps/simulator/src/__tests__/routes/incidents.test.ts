import fs from "fs";
import path from "path";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { createIncidentRoutes } from "../../routes/incidents";
import type { RouteContext } from "../../routes/types";
import { IncidentManager } from "../../modules/IncidentManager";
import { RoadNetwork } from "../../modules/RoadNetwork";
import type { Edge } from "../../types";
import { writeMap, type WorldMap } from "../fixtures/trafficWorld";

// Mock logger to suppress output
vi.mock("../../utils/logger", () => ({
  default: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

const mockIncidentDTO = {
  id: "inc-1",
  edgeIds: ["e1"],
  type: "accident",
  severity: 0.5,
  speedFactor: 0.2,
  startTime: Date.now(),
  duration: 60000,
  expiresAt: Date.now() + 60000,
  autoClears: true,
  position: [-1.3, 36.8] as [number, number],
};

function createMockContext(): RouteContext {
  return {
    jobManager: {} as RouteContext["jobManager"],
    network: {
      getEdge: vi.fn().mockReturnValue({
        id: "e1",
        start: { coordinates: [-1.3, 36.8] },
        end: { coordinates: [-1.31, 36.81] },
      }),
      getRandomEdge: vi.fn().mockReturnValue({
        id: "e1",
        start: { coordinates: [-1.3, 36.8] },
        end: { coordinates: [-1.31, 36.81] },
      }),
      getOppositeEdge: vi.fn().mockReturnValue(undefined),
    } as unknown as RouteContext["network"],
    vehicleManager: {} as RouteContext["vehicleManager"],
    fleetManager: {} as RouteContext["fleetManager"],
    incidentManager: {
      getActiveIncidents: vi.fn().mockReturnValue([{ id: "inc-1" }]),
      toDTO: vi.fn().mockReturnValue(mockIncidentDTO),
      createIncident: vi.fn().mockReturnValue({ id: "inc-1" }),
      removeIncident: vi.fn().mockReturnValue(true),
    } as unknown as RouteContext["incidentManager"],
    recordingManager: {} as RouteContext["recordingManager"],
    simulationController: {} as RouteContext["simulationController"],
    scenarioManager: {} as RouteContext["scenarioManager"],

    generationManager: {} as RouteContext["generationManager"],
    weatherManager: {} as RouteContext["weatherManager"],
  };
}

function createApp(ctx: RouteContext) {
  const app = express();
  app.use(express.json());
  app.use(createIncidentRoutes(ctx));
  return app;
}

describe("Incident routes", () => {
  let ctx: RouteContext;
  let app: ReturnType<typeof express>;

  beforeEach(() => {
    ctx = createMockContext();
    app = createApp(ctx);
  });

  describe("GET /incidents", () => {
    it("should return active incidents", async () => {
      const res = await request(app).get("/incidents");
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].type).toBe("accident");
    });

    it("should return 500 if getActiveIncidents throws", async () => {
      (ctx.incidentManager.getActiveIncidents as ReturnType<typeof vi.fn>).mockImplementation(
        () => {
          throw new Error("boom");
        }
      );
      const res = await request(app).get("/incidents");
      expect(res.status).toBe(500);
    });
  });

  describe("POST /incidents", () => {
    it("should create an incident with valid data", async () => {
      const res = await request(app)
        .post("/incidents")
        .send({
          edgeIds: ["e1"],
          type: "accident",
          duration: 60000,
          severity: 0.5,
        });
      expect(res.status).toBe(201);
      expect(ctx.incidentManager.createIncident).toHaveBeenCalled();
    });

    it("should reject missing edgeIds", async () => {
      const res = await request(app).post("/incidents").send({
        type: "accident",
        duration: 60000,
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
      expect(res.body.details.some((d: string) => d.includes("edgeIds"))).toBe(true);
    });

    it("should reject invalid type", async () => {
      const res = await request(app)
        .post("/incidents")
        .send({
          edgeIds: ["e1"],
          type: "invalid",
          duration: 60000,
        });
      expect(res.status).toBe(400);
      expect(res.body.details.some((d: string) => d.includes("type must be one of"))).toBe(true);
    });

    it("should reject invalid duration", async () => {
      const res = await request(app)
        .post("/incidents")
        .send({
          edgeIds: ["e1"],
          type: "accident",
          duration: -1,
        });
      expect(res.status).toBe(400);
      expect(res.body.details.some((d: string) => d.includes("duration"))).toBe(true);
    });

    it("should reject severity out of range", async () => {
      const res = await request(app)
        .post("/incidents")
        .send({
          edgeIds: ["e1"],
          type: "accident",
          duration: 60000,
          severity: 1.5,
        });
      expect(res.status).toBe(400);
      expect(res.body.details.some((d: string) => d.includes("severity"))).toBe(true);
    });

    it("should accept missing severity (optional)", async () => {
      const res = await request(app)
        .post("/incidents")
        .send({
          edgeIds: ["e1"],
          type: "accident",
          duration: 60000,
        });
      expect(res.status).toBe(201);
    });
  });

  describe("DELETE /incidents/:id", () => {
    it("should remove an incident", async () => {
      const res = await request(app).delete("/incidents/inc-1");
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: "removed" });
    });

    it("should return 404 for non-existent incident", async () => {
      (ctx.incidentManager.removeIncident as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const res = await request(app).delete("/incidents/non-existent");
      expect(res.status).toBe(404);
    });
  });

  describe("POST /incidents/random", () => {
    it("should create a random incident", async () => {
      const res = await request(app).post("/incidents/random");
      expect(res.status).toBe(201);
      expect(ctx.incidentManager.createIncident).toHaveBeenCalled();
    });

    it("affects both directions of a two-way road", async () => {
      vi.mocked(ctx.network.getOppositeEdge).mockReturnValue({ id: "e1-back" } as Edge);
      await request(app).post("/incidents/random");
      expect(vi.mocked(ctx.incidentManager.createIncident).mock.calls[0][0]).toEqual([
        "e1",
        "e1-back",
      ]);
    });
  });

  describe("POST /incidents/at-position", () => {
    // A road along the equator with no junction for 400 m, a side street that
    // ends 60 m north of its middle, and a one-way street 300 m south.
    const map: WorldMap = {
      at: {
        west: [0, 0],
        east: [400, 0],
        dead: [200, 60],
        far: [200, 200],
        from: [0, -300],
        to: [400, -300],
      },
      ways: [[["west", "east"]], [["dead", "far"]], [["from", "to"], { oneway: "yes" }]],
    };
    const DEG = 1 / 111_195;
    let network: RoadNetwork;
    let incidents: IncidentManager;

    beforeAll(() => {
      const file = writeMap(map);
      network = new RoadNetwork(file);
      fs.rmSync(path.dirname(file), { recursive: true });
    });

    beforeEach(() => {
      incidents = new IncidentManager();
      app = createApp({ ...ctx, network, incidentManager: incidents });
    });

    const place = (x: number, y: number, body: object = { type: "closure" }) =>
      request(app)
        .post("/incidents/at-position")
        .send({ lat: y * DEG, lng: x * DEG, ...body });

    /** Both ends of an edge, [north, east] in metres. */
    const roadOf = (edgeId: string) => {
      const { start, end } = network.getEdge(edgeId) as Edge;
      return [start, end].map((node) => node.coordinates.map((c) => Math.round(c / DEG)));
    };

    it("takes the road nearest to the click, not the one with the nearest junction", async () => {
      const res = await place(200, 20);
      expect(res.status).toBe(201);
      for (const id of res.body.edgeIds) for (const [y] of roadOf(id)) expect(y).toBe(0);
      const [lat, lng] = res.body.position;
      expect(lat / DEG).toBeCloseTo(0, 0);
      expect(lng / DEG).toBeCloseTo(200, 0);
    });

    it("closes both directions of a two-way road and one of a one-way street", async () => {
      const both = await place(200, 5);
      expect(both.body.edgeIds).toHaveLength(2);
      const [there, back] = both.body.edgeIds.map(roadOf);
      expect(back).toEqual([...there].reverse());

      const oneWay = await place(200, -290);
      expect(oneWay.body.edgeIds).toHaveLength(1);
    });

    it("refuses a click far from any road", async () => {
      const res = await place(200, 3000);
      expect(res.status).toBe(400);
      expect(res.body.error).toContain("No road found");
      expect(incidents.getActiveIncidents()).toHaveLength(0);
    });

    it("takes a duration and a severity", async () => {
      const res = await place(200, 5, { type: "accident", duration: 900_000, severity: 0.8 });
      expect(res.body).toMatchObject({ duration: 900_000, severity: 0.8, autoClears: true });
      expect(res.body.expiresAt).toBe(res.body.startTime + 900_000);
    });

    it("keeps an incident until it is removed when the duration is null", async () => {
      const res = await place(200, 5, { type: "closure", duration: null });
      expect(res.body).toMatchObject({ duration: null, expiresAt: null, autoClears: false });
    });

    it("still picks a duration and a severity for a call without them", async () => {
      const res = await place(200, 5, { type: "construction" });
      expect(res.status).toBe(201);
      expect(res.body.duration).toBeGreaterThanOrEqual(30_000);
      expect(res.body.duration).toBeLessThanOrEqual(300_000);
      expect(res.body.severity).toBeGreaterThanOrEqual(0.3);
      expect(res.body.severity).toBeLessThanOrEqual(0.8);
    });

    it.each([{ duration: 0 }, { duration: "1h" }, { severity: 1.5 }, { severity: "bad" }])(
      "rejects %o",
      async (wrong) => {
        const res = await place(200, 5, { type: "accident", ...wrong });
        expect(res.status).toBe(400);
        expect(res.body.details[0]).toContain(Object.keys(wrong)[0]);
      }
    );

    it("should reject missing lat/lng", async () => {
      const res = await request(app).post("/incidents/at-position").send({
        type: "accident",
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
      expect(res.body.details.some((d: string) => d.includes("lat") || d.includes("lng"))).toBe(
        true
      );
    });

    it("should reject invalid type", async () => {
      const res = await place(200, 5, { type: "invalid" });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
      expect(res.body.details.some((d: string) => d.includes("type must be one of"))).toBe(true);
    });
  });
});
