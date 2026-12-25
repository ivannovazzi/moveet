import { describe, it, expect, vi, beforeEach } from "vitest";
import { get, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import request from "supertest";
import { createVehicleRoutes } from "../../routes/vehicles";
import type { RouteContext } from "../../routes/types";

// Mock logger to suppress output
vi.mock("../../utils/logger", () => ({
  default: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

function createMockContext(): RouteContext {
  return {
    jobManager: {} as RouteContext["jobManager"],
    network: {
      getBoundingBox: vi.fn().mockReturnValue({ minLat: -2, maxLat: 0, minLon: 36, maxLon: 38 }),
      findNearestNode: vi.fn().mockReturnValue({
        id: "node-1",
        coordinates: [-1.3, 36.8],
        connections: [],
      }),
      findNearestRoad: vi.fn().mockResolvedValue({ name: "Main Street", id: "road-1" }),
      searchByName: vi.fn().mockResolvedValue([{ name: "Main Street", id: "road-1" }]),
    } as unknown as RouteContext["network"],
    vehicleManager: {
      getVehicles: vi.fn().mockResolvedValue([
        {
          id: "v1",
          name: "Car 1",
          position: [-1.3, 36.8],
          speed: 40,
          heading: 90,
        },
      ]),
      getDirections: vi.fn().mockReturnValue([]),
      eachDirection: vi.fn().mockReturnValue([]),
      getDirection: vi.fn(),
      hasVehicle: vi.fn().mockReturnValue(true),
    } as unknown as RouteContext["vehicleManager"],
    fleetManager: {} as RouteContext["fleetManager"],
    incidentManager: {} as RouteContext["incidentManager"],
    recordingManager: {} as RouteContext["recordingManager"],
    simulationController: {
      getReplayDirections: vi.fn().mockReturnValue(undefined),
      setDirections: vi.fn().mockResolvedValue([
        {
          vehicleId: "v1",
          status: "ok",
          route: { start: [0, 0], end: [1, 1], distance: 100 },
          eta: 60,
        },
      ]),
    } as unknown as RouteContext["simulationController"],
    scenarioManager: {} as RouteContext["scenarioManager"],

    generationManager: {} as RouteContext["generationManager"],
    weatherManager: {} as RouteContext["weatherManager"],
  };
}

function createApp(ctx: RouteContext) {
  const app = express();
  app.use(express.json());
  app.use(createVehicleRoutes(ctx));
  return app;
}

describe("Vehicle routes", () => {
  let ctx: RouteContext;
  let app: ReturnType<typeof express>;

  beforeEach(() => {
    ctx = createMockContext();
    app = createApp(ctx);
  });

  describe("GET /vehicle-types", () => {
    it("should return vehicle profiles", async () => {
      const res = await request(app).get("/vehicle-types");
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("car");
      expect(res.body).toHaveProperty("truck");
      expect(res.body).toHaveProperty("motorcycle");
      expect(res.body).toHaveProperty("ambulance");
      expect(res.body).toHaveProperty("bus");
    });
  });

  describe("GET /vehicles", () => {
    it("should return vehicles list", async () => {
      const res = await request(app).get("/vehicles");
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].id).toBe("v1");
    });
  });

  describe("GET /directions", () => {
    it("should return directions", async () => {
      const res = await request(app).get("/directions");
      expect(res.status).toBe(200);
      expect(res.type).toBe("application/json");
      expect(res.body).toEqual([]);
    });

    it("should return 500 if the first route cannot be read", async () => {
      serving(function* () {
        yield {
          toJSON() {
            throw new Error("boom");
          },
        };
      });
      const res = await request(app).get("/directions?edges=true");
      expect(res.status).toBe(500);
    });

    it("breaks the answer off if a later route cannot be read", async () => {
      serving(function* () {
        yield direction("v1");
        throw new Error("boom");
      });
      await expect(request(app).get("/directions?edges=true")).rejects.toThrow();
    });

    it("makes routes no faster than the client reads them, and stops when it leaves", async () => {
      const total = 200;
      let made = 0;
      const stopped = new Promise<void>((resolve) => {
        serving(function* () {
          try {
            for (; made < total; made++) yield { ...direction("v1"), padding: "x".repeat(1e6) };
          } finally {
            resolve();
          }
        });
      });
      const server = app.listen(0);
      try {
        const { port } = server.address() as AddressInfo;
        const res = await new Promise<IncomingMessage>((resolve, reject) => {
          get({ port, path: "/directions?edges=true" }, resolve).on("error", reject);
        });
        res.on("error", () => {});
        let seen = 0;
        do {
          seen = made;
          await new Promise((resolve) => setTimeout(resolve, 100));
        } while (seen === 0 || made !== seen);
        expect(made).toBeLessThan(total);
        res.destroy();
        await stopped;
        expect(made).toBeLessThan(total);
      } finally {
        server.close();
      }
    });

    const serving = (routes: () => Generator) =>
      (ctx.vehicleManager.eachDirection as ReturnType<typeof vi.fn>).mockImplementation(routes);
    const direction = (vehicleId: string) => ({
      vehicleId,
      route: { edges: [{ id: "e1" }, { id: "e2" }], distance: 1.5 },
      eta: 60,
      reason: "random",
    });
    const replaying = (...ids: string[]) =>
      (
        ctx.simulationController as unknown as { getReplayDirections: ReturnType<typeof vi.fn> }
      ).getReplayDirections.mockReturnValue(new Map(ids.map((id) => [id, direction(id)])));

    it("lists routes with their edges only when the client asks for them", async () => {
      serving(function* () {
        yield direction("v1");
        yield direction("v2");
      });
      for (const url of ["/directions", "/directions?edges=false"]) {
        await request(app).get(url);
        expect(ctx.vehicleManager.getDirections).toHaveBeenLastCalledWith({ edges: false });
      }
      expect(ctx.vehicleManager.eachDirection).not.toHaveBeenCalled();
      const full = await request(app).get("/directions?edges=true");
      expect(full.body).toEqual([direction("v1"), direction("v2")]);
      expect(ctx.vehicleManager.getDirections).toHaveBeenCalledTimes(2);
    });

    it("rejects an edges value that is not a boolean", async () => {
      const res = await request(app).get("/directions?edges=no");
      expect(res.status).toBe(400);
    });

    it("returns the replayed routes while a recording plays", async () => {
      replaying("r1");
      const full = await request(app).get("/directions?edges=true");
      expect(full.body).toEqual([direction("r1")]);
      const lean = await request(app).get("/directions");
      expect(lean.body).toEqual([{ ...direction("r1"), route: { edges: [], distance: 1.5 } }]);
      expect(ctx.vehicleManager.getDirections).not.toHaveBeenCalled();
      expect(ctx.vehicleManager.eachDirection).not.toHaveBeenCalled();
    });

    it("returns one vehicle's route, nothing when it has none, or 404", async () => {
      const getDirection = ctx.vehicleManager.getDirection as ReturnType<typeof vi.fn>;
      getDirection.mockReturnValueOnce(direction("v1"));
      const found = await request(app).get("/directions/v1");
      expect(found.status).toBe(200);
      expect(found.body).toEqual(direction("v1"));
      expect(getDirection).toHaveBeenCalledWith("v1");

      const hasVehicle = ctx.vehicleManager.hasVehicle as ReturnType<typeof vi.fn>;
      hasVehicle.mockImplementation((id: string) => id === "v2");
      const none = await request(app).get("/directions/v2");
      expect(none.status).toBe(204);
      expect(none.text).toBe("");

      const unknown = await request(app).get("/directions/v3");
      expect(unknown.status).toBe(404);
      expect(unknown.body.error).toContain("v3");
    });

    it("returns one vehicle's replayed route", async () => {
      replaying("r1");
      expect((await request(app).get("/directions/r1")).body).toEqual(direction("r1"));
      expect((await request(app).get("/directions/v1")).status).toBe(204);
    });
  });

  describe("POST /direction", () => {
    it("should dispatch directions", async () => {
      const res = await request(app)
        .post("/direction")
        .send([{ id: "v1", lat: -1.3, lng: 36.8 }]);
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("direction");
      expect(res.body.results).toHaveLength(1);
    });

    it("should reject non-array body", async () => {
      const res = await request(app).post("/direction").send({ id: "v1", lat: -1.3, lng: 36.8 });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
    });

    it("should reject empty array", async () => {
      const res = await request(app).post("/direction").send([]);
      expect(res.status).toBe(400);
    });

    it("should validate vehicle id exists", async () => {
      (ctx.vehicleManager.hasVehicle as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const res = await request(app)
        .post("/direction")
        .send([{ id: "ghost", lat: -1.3, lng: 36.8 }]);
      expect(res.status).toBe(400);
      expect(res.body.details[0]).toContain("not found");
    });

    it("should validate coordinates are numbers", async () => {
      const res = await request(app)
        .post("/direction")
        .send([{ id: "v1", lat: "bad", lng: 36.8 }]);
      expect(res.status).toBe(400);
      expect(res.body.details[0]).toContain("lat");
    });

    it("should reject coordinates outside bounding box", async () => {
      const res = await request(app)
        .post("/direction")
        .send([{ id: "v1", lat: 50, lng: 100 }]);
      expect(res.status).toBe(400);
      expect(res.body.details[0]).toContain("outside");
    });

    it("should scale the longitude margin by cos(latitude)", async () => {
      // High-latitude bbox: mid latitude 60° → cos = 0.5 → lng margin 0.1/0.5 = 0.2
      (ctx.network.getBoundingBox as ReturnType<typeof vi.fn>).mockReturnValue({
        minLat: 59,
        maxLat: 61,
        minLon: 10,
        maxLon: 12,
      });

      // 0.15° beyond maxLon: outside the flat 0.1 margin but inside the scaled 0.2 margin
      const okRes = await request(app)
        .post("/direction")
        .send([{ id: "v1", lat: 60, lng: 12.15 }]);
      expect(okRes.status).toBe(200);

      // Beyond the scaled margin is still rejected
      const farRes = await request(app)
        .post("/direction")
        .send([{ id: "v1", lat: 60, lng: 12.25 }]);
      expect(farRes.status).toBe(400);

      // The latitude margin is NOT widened: 0.15° beyond maxLat is rejected
      const latRes = await request(app)
        .post("/direction")
        .send([{ id: "v1", lat: 61.15, lng: 11 }]);
      expect(latRes.status).toBe(400);
    });

    it("should validate waypoints when provided", async () => {
      const res = await request(app)
        .post("/direction")
        .send([{ id: "v1", waypoints: [{ lat: "bad", lng: 36.8 }] }]);
      expect(res.status).toBe(400);
      expect(res.body.details[0]).toContain("waypoints");
    });

    it("should validate missing id field", async () => {
      const res = await request(app)
        .post("/direction")
        .send([{ lat: -1.3, lng: 36.8 }]);
      expect(res.status).toBe(400);
      expect(res.body.details[0]).toContain("id");
    });
  });

  describe("POST /find-node", () => {
    it("should return nearest node coordinates", async () => {
      const res = await request(app).post("/find-node").send([36.8, -1.3]);
      expect(res.status).toBe(200);
      // Returns [lng, lat] format
      expect(res.body).toHaveLength(2);
    });

    it("should reject invalid coordinates", async () => {
      const res = await request(app).post("/find-node").send({ foo: "bar" });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
    });
  });

  describe("POST /find-road", () => {
    it("should return nearest road", async () => {
      const res = await request(app).post("/find-road").send([36.8, -1.3]);
      expect(res.status).toBe(200);
      expect(res.body.name).toBe("Main Street");
    });

    it("should reject invalid coordinates", async () => {
      const res = await request(app).post("/find-road").send("not-coords");
      expect(res.status).toBe(400);
    });
  });

  describe("POST /search", () => {
    it("should return search results", async () => {
      const res = await request(app).post("/search").send({ query: "Main" });
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
    });

    it("should reject missing query", async () => {
      const res = await request(app).post("/search").send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
      expect(res.body.details.some((d: string) => d.includes("query"))).toBe(true);
    });
  });
});
