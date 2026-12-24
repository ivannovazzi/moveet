import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { createJobRoutes } from "../../routes/jobs";
import { UnreachableStopError } from "../../modules/JobManager";
import type { RouteContext } from "../../routes/types";
import type { JobDTO } from "@moveet/shared-types";

/** Nairobi-ish box; every in-bounds fixture below sits inside it. */
const BBOX = { minLat: -1.4, maxLat: -1.2, minLon: 36.7, maxLon: 37.0 };

const IN_BOUNDS = { lat: -1.3, lng: 36.85 };
const FAR_AWAY = { lat: 48.85, lng: 2.35 };

function job(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    id: "job-1",
    reference: "JOB-0001",
    status: "en_route",
    pickup: { position: [IN_BOUNDS.lat, IN_BOUNDS.lng] },
    dropoff: { position: [-1.31, 36.9] },
    strategy: "nearest",
    createdAt: 0,
    slaSeconds: 900,
    slaDeadline: 900_000,
    slaBreached: false,
    ...overrides,
  };
}

function createMockContext(): RouteContext {
  return {
    network: {
      getBoundingBox: vi.fn().mockReturnValue(BBOX),
    } as unknown as RouteContext["network"],
    vehicleManager: {
      hasVehicle: vi.fn().mockReturnValue(true),
    } as unknown as RouteContext["vehicleManager"],
    fleetManager: {} as RouteContext["fleetManager"],
    jobManager: {
      getJobs: vi.fn().mockReturnValue([job()]),
      createJob: vi.fn().mockResolvedValue(job()),
      reassignJob: vi.fn().mockResolvedValue(job({ vehicleId: "v2" })),
      cancelJob: vi.fn().mockReturnValue(job({ status: "cancelled" })),
      deleteJob: vi.fn(),
      jobForVehicleId: vi.fn().mockReturnValue(undefined),
    } as unknown as RouteContext["jobManager"],
    incidentManager: {} as RouteContext["incidentManager"],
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
  app.use(createJobRoutes(ctx));
  return app;
}

describe("Job routes", () => {
  let ctx: RouteContext;
  let app: ReturnType<typeof express>;

  beforeEach(() => {
    ctx = createMockContext();
    app = createApp(ctx);
  });

  describe("GET /jobs", () => {
    it("returns the whole board", async () => {
      const res = await request(app).get("/jobs");

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0].reference).toBe("JOB-0001");
    });
  });

  describe("POST /jobs", () => {
    it("creates a job and returns it post-assignment", async () => {
      const body = { pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 } };

      const res = await request(app).post("/jobs").send(body);

      expect(res.status).toBe(201);
      expect(res.body.status).toBe("en_route");
      expect(ctx.jobManager.createJob).toHaveBeenCalledWith(expect.objectContaining(body));
    });

    it("accepts a strategy and SLA budget", async () => {
      const res = await request(app)
        .post("/jobs")
        .send({
          pickup: IN_BOUNDS,
          dropoff: { lat: -1.31, lng: 36.9 },
          strategy: "best_eta",
          slaSeconds: 300,
        });

      expect(res.status).toBe(201);
      expect(ctx.jobManager.createJob).toHaveBeenCalledWith(
        expect.objectContaining({ strategy: "best_eta", slaSeconds: 300 })
      );
    });

    it("rejects a missing dropoff", async () => {
      const res = await request(app).post("/jobs").send({ pickup: IN_BOUNDS });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
      expect(ctx.jobManager.createJob).not.toHaveBeenCalled();
    });

    it("rejects an unknown strategy", async () => {
      const res = await request(app)
        .post("/jobs")
        .send({ pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 }, strategy: "vibes" });

      expect(res.status).toBe(400);
    });

    it("rejects the manual strategy without a vehicleId", async () => {
      const res = await request(app)
        .post("/jobs")
        .send({ pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 }, strategy: "manual" });

      expect(res.status).toBe(400);
      expect(ctx.jobManager.createJob).not.toHaveBeenCalled();
    });

    it("rejects a pickup outside the road network", async () => {
      const res = await request(app)
        .post("/jobs")
        .send({ pickup: FAR_AWAY, dropoff: { lat: -1.31, lng: 36.9 } });

      expect(res.status).toBe(400);
      expect(res.body.details).toContain("pickup is outside the road network bounds");
      expect(ctx.jobManager.createJob).not.toHaveBeenCalled();
    });

    it("rejects a dropoff outside the road network", async () => {
      const res = await request(app).post("/jobs").send({ pickup: IN_BOUNDS, dropoff: FAR_AWAY });

      expect(res.status).toBe(400);
      expect(res.body.details).toContain("dropoff is outside the road network bounds");
    });

    it("rejects an out-of-range latitude before any bounds check", async () => {
      const res = await request(app)
        .post("/jobs")
        .send({ pickup: { lat: 120, lng: 36.85 }, dropoff: { lat: -1.31, lng: 36.9 } });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed");
    });

    it("names the stop no vehicle could ever reach", async () => {
      const reasons = ["dropoff is cut off"];
      vi.mocked(ctx.jobManager.createJob).mockRejectedValue(new UnreachableStopError(reasons));

      const res = await request(app)
        .post("/jobs")
        .send({ pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 } });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "Validation failed", details: reasons });
    });

    it("404s a manual job naming a vehicle that does not exist", async () => {
      vi.mocked(ctx.vehicleManager.hasVehicle).mockReturnValue(false);

      const res = await request(app)
        .post("/jobs")
        .send({ pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 }, vehicleId: "ghost" });

      expect(res.status).toBe(404);
      expect(res.body.error).toBe('Vehicle "ghost" not found');
      expect(ctx.jobManager.createJob).not.toHaveBeenCalled();
    });

    it("409s a manual job naming a vehicle that is already on a job", async () => {
      vi.mocked(ctx.jobManager.jobForVehicleId).mockReturnValue(job({ id: "job-9" }));

      const res = await request(app)
        .post("/jobs")
        .send({ pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 }, vehicleId: "v2" });

      expect(res.status).toBe(409);
      expect(res.body.error).toBe('Vehicle "v2" is already on JOB-0001');
      expect(res.body.job).toEqual({ id: "job-9", reference: "JOB-0001", status: "en_route" });
      expect(ctx.jobManager.createJob).not.toHaveBeenCalled();
    });

    it("does not look up a vehicle when none was named", async () => {
      await request(app)
        .post("/jobs")
        .send({ pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 } });

      expect(ctx.vehicleManager.hasVehicle).not.toHaveBeenCalled();
    });
  });

  describe("POST /jobs/:id/assign", () => {
    it("re-assigns a job to a named vehicle", async () => {
      const res = await request(app).post("/jobs/job-1/assign").send({ vehicleId: "v2" });

      expect(res.status).toBe(200);
      expect(res.body.vehicleId).toBe("v2");
      expect(ctx.jobManager.reassignJob).toHaveBeenCalledWith("job-1", { vehicleId: "v2" });
    });

    it("surfaces a manager rejection as a 400", async () => {
      vi.mocked(ctx.jobManager.reassignJob).mockRejectedValue(
        new Error("Job JOB-0001 has already been picked up")
      );

      const res = await request(app).post("/jobs/job-1/assign").send({ vehicleId: "v2" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Job JOB-0001 has already been picked up");
    });

    it("rejects the manual strategy without a vehicleId", async () => {
      const res = await request(app).post("/jobs/job-1/assign").send({ strategy: "manual" });

      expect(res.status).toBe(400);
      expect(ctx.jobManager.reassignJob).not.toHaveBeenCalled();
    });

    it("404s an unknown vehicle", async () => {
      vi.mocked(ctx.vehicleManager.hasVehicle).mockReturnValue(false);

      const res = await request(app).post("/jobs/job-1/assign").send({ vehicleId: "ghost" });

      expect(res.status).toBe(404);
      expect(ctx.jobManager.reassignJob).not.toHaveBeenCalled();
    });

    it("409s a vehicle already on a DIFFERENT job", async () => {
      vi.mocked(ctx.jobManager.jobForVehicleId).mockReturnValue(job({ id: "job-9" }));

      const res = await request(app).post("/jobs/job-1/assign").send({ vehicleId: "v2" });

      expect(res.status).toBe(409);
      expect(ctx.jobManager.reassignJob).not.toHaveBeenCalled();
    });

    it("allows re-assigning to the vehicle already on THIS job", async () => {
      vi.mocked(ctx.jobManager.jobForVehicleId).mockReturnValue(job({ id: "job-1" }));

      const res = await request(app).post("/jobs/job-1/assign").send({ vehicleId: "v2" });

      expect(res.status).toBe(200);
      expect(ctx.jobManager.reassignJob).toHaveBeenCalledWith("job-1", { vehicleId: "v2" });
    });
  });

  describe("POST /jobs/:id/cancel", () => {
    it("cancels a live job", async () => {
      const res = await request(app).post("/jobs/job-1/cancel");

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("cancelled");
      expect(ctx.jobManager.cancelJob).toHaveBeenCalledWith("job-1");
    });

    it("surfaces a manager rejection as a 400", async () => {
      vi.mocked(ctx.jobManager.cancelJob).mockImplementation(() => {
        throw new Error("Job JOB-0001 is already complete");
      });

      const res = await request(app).post("/jobs/job-1/cancel");

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Job JOB-0001 is already complete");
    });
  });

  describe("DELETE /jobs/:id", () => {
    it("removes a finished job", async () => {
      const res = await request(app).delete("/jobs/job-1");

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("deleted");
      expect(ctx.jobManager.deleteJob).toHaveBeenCalledWith("job-1");
    });

    it("surfaces a manager rejection as a 400", async () => {
      vi.mocked(ctx.jobManager.deleteJob).mockImplementation(() => {
        throw new Error("Job JOB-0001 is still en_route; cancel it first");
      });

      const res = await request(app).delete("/jobs/job-1");

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/cancel it first/);
    });
  });

  describe("stops, demand and strategies", () => {
    const body = { pickup: IN_BOUNDS, dropoff: { lat: -1.31, lng: 36.9 } };

    it("passes demand, windows and service times on", async () => {
      const request_ = {
        pickup: {
          ...body.pickup,
          window: { startSeconds: 60, endSeconds: 600 },
          serviceSeconds: 0,
        },
        dropoff: { ...body.dropoff, window: { endSeconds: 1800 }, serviceSeconds: 120 },
        demand: 3,
        strategy: "insertion",
      };
      const res = await request(app).post("/jobs").send(request_);
      expect(res.status).toBe(201);
      expect(ctx.jobManager.createJob).toHaveBeenCalledWith(expect.objectContaining(request_));
    });

    it.each([
      ["demand 0", { demand: 0 }],
      ["half a parcel", { demand: 1.5 }],
      [
        "a window that ends before it starts",
        { pickup: { ...IN_BOUNDS, window: { startSeconds: 60, endSeconds: 30 } } },
      ],
      ["a negative service time", { dropoff: { ...body.dropoff, serviceSeconds: -1 } }],
      ["an unknown strategy", { strategy: "luck" }],
    ])("refuses %s", async (_name, over) => {
      const res = await request(app)
        .post("/jobs")
        .send({ ...body, ...over });
      expect(res.status).toBe(400);
      expect(ctx.jobManager.createJob).not.toHaveBeenCalled();
    });

    it("refuses the external strategy without a dispatcher, and takes no URL for one", async () => {
      for (const [path, send] of [
        ["/jobs", { ...body, strategy: "external", url: "http://elsewhere" }],
        ["/jobs/job-1/assign", { strategy: "external" }],
      ] as const) {
        const res = await request(app).post(path).send(send);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("No external dispatcher is configured");
      }
      Object.assign(ctx.jobManager, { hasExternal: true });
      const res = await request(app)
        .post("/jobs")
        .send({ ...body, strategy: "external" });
      expect(res.status).toBe(201);
    });
  });
});
