import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import { createConditionRoutes } from "../../routes/conditions";
import { ConditionManager, StartPointManager } from "../../modules/conditions";
import type { RouteContext } from "../../routes/types";

const BBOX = { minLat: -1.4, maxLat: -1.2, minLon: 36.7, maxLon: 36.9 };

describe("condition routes", () => {
  let app: express.Express;
  let conditions: ConditionManager;
  let startPoints: StartPointManager;
  let relocate: ReturnType<typeof vi.fn>;
  let busy: Set<string>;

  beforeEach(() => {
    conditions = new ConditionManager();
    startPoints = new StartPointManager();
    relocate = vi.fn((id: string, placement: { position: [number, number] }) => ({
      id,
      position: placement.position,
    }));
    busy = new Set();
    const ctx = {
      vehicleManager: {
        conditions,
        startPoints,
        relocate,
        hasVehicle: (id: string) => id === "7" || id === "8",
      },
      jobManager: { isVehicleBusy: (id: string) => busy.has(id) },
      network: { getBoundingBox: () => BBOX },
    } as unknown as RouteContext;
    app = express();
    app.use(express.json());
    app.use(createConditionRoutes(ctx));
  });

  describe("/conditions", () => {
    it("creates, lists, reads and removes a condition", async () => {
      const created = await request(app)
        .post("/conditions")
        .send({
          id: "tunnel",
          target: { vehicleIds: ["7"] },
          faults: { signal: { lossProbability: 1, storeAndForward: true } },
          durationMs: 60_000,
        });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ id: "tunnel", state: "active" });
      expect(created.body.endsAt - created.body.startsAt).toBe(60_000);

      const list = await request(app).get("/conditions");
      expect(list.body.map((c: { id: string }) => c.id)).toEqual(["tunnel"]);
      expect((await request(app).get("/conditions/tunnel")).status).toBe(200);

      expect((await request(app).delete("/conditions/tunnel")).status).toBe(204);
      expect((await request(app).delete("/conditions/tunnel")).status).toBe(404);
      expect((await request(app).get("/conditions/tunnel")).status).toBe(404);
    });

    it("stacks several conditions on one vehicle", async () => {
      await request(app)
        .post("/conditions")
        .send({ target: { vehicleIds: ["7"] }, park: { jitterMeters: 2 } });
      await request(app)
        .post("/conditions")
        .send({
          target: { all: true },
          faults: { battery: { initialPercent: 15, drainPercentPerHour: 5, dieAtPercent: 2 } },
        });
      await request(app)
        .post("/conditions")
        .send({
          target: { vehicleIds: ["7"] },
          faults: { gpsDrift: { sigmaMeters: 6, tauSeconds: 20 } },
        });

      expect(conditions.faultLayers("7", Date.now())).toHaveLength(3);
      expect(conditions.parkFor("7", Date.now())).toEqual({ jitterMeters: 2 });
    });

    it("answers 409 on a duplicate id and 400 on an invalid body", async () => {
      const body = { id: "x", target: { all: true }, park: {} };
      expect((await request(app).post("/conditions").send(body)).status).toBe(201);
      const conflict = await request(app).post("/conditions").send(body);
      expect(conflict.status).toBe(409);

      const invalid = await request(app)
        .post("/conditions")
        .send({ target: { all: true }, faults: { signal: { lossProbability: 2 } } });
      expect(invalid.status).toBe(400);
      expect(invalid.body.error).toBe("Validation failed");
    });

    it("answers 409 once 1000 conditions are live", async () => {
      for (let i = 0; i < 1000; i++) conditions.add({ target: { all: true }, park: {} });
      const res = await request(app)
        .post("/conditions")
        .send({ target: { all: true }, park: {} });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/1000/);
    });

    it("clears every condition", async () => {
      await request(app)
        .post("/conditions")
        .send({ target: { all: true }, park: {} });
      await request(app)
        .post("/conditions")
        .send({ target: { all: true }, park: {} });
      const res = await request(app).delete("/conditions");
      expect(res.body).toEqual({ removed: 2 });
      expect(conditions.hasAny()).toBe(false);
    });
  });

  describe("/start-points", () => {
    it("replaces and returns the list", async () => {
      const startPoints = [
        { vehicleTypes: ["ambulance"], position: [-1.29, 36.82], spreadMeters: 200 },
        { vehicleIds: ["7"], position: [-1.3, 36.8], heading: 90 },
      ];
      const put = await request(app).put("/start-points").send({ startPoints });
      expect(put.status).toBe(200);
      expect(put.body).toEqual({ startPoints });
      expect((await request(app).get("/start-points")).body).toEqual({ startPoints });
    });

    it("rejects a point outside the network bounds and a point without a selector", async () => {
      const far = await request(app)
        .put("/start-points")
        .send({ startPoints: [{ all: true, position: [10, 10] }] });
      expect(far.status).toBe(400);
      expect(far.body.details[0]).toMatch(/outside the road network/);

      const loose = await request(app)
        .put("/start-points")
        .send({ startPoints: [{ position: [-1.3, 36.8] }] });
      expect(loose.status).toBe(400);
    });
  });

  describe("POST /vehicles/:id/relocate", () => {
    it("relocates a vehicle", async () => {
      const res = await request(app)
        .post("/vehicles/7/relocate")
        .send({ position: [-1.3, 36.8], heading: 45, destination: [-1.25, 36.85] });
      expect(res.status).toBe(200);
      expect(relocate).toHaveBeenCalledWith("7", {
        position: [-1.3, 36.8],
        heading: 45,
        destination: [-1.25, 36.85],
      });
    });

    it("answers 404, 409 and 400 for unknown, busy and out-of-bounds", async () => {
      expect(
        (
          await request(app)
            .post("/vehicles/9/relocate")
            .send({ position: [-1.3, 36.8] })
        ).status
      ).toBe(404);
      busy.add("8");
      expect(
        (
          await request(app)
            .post("/vehicles/8/relocate")
            .send({ position: [-1.3, 36.8] })
        ).status
      ).toBe(409);
      expect(
        (
          await request(app)
            .post("/vehicles/7/relocate")
            .send({ position: [5, 5] })
        ).status
      ).toBe(400);
      expect(relocate).not.toHaveBeenCalled();
    });
  });
});
