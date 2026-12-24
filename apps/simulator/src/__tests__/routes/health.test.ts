import { describe, it, expect, vi } from "vitest";
import express from "express";
import request from "supertest";
import { createHealthRoutes, type HealthContext } from "../../routes/health";

// Mock logger to suppress output
vi.mock("../../utils/logger", () => ({
  default: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

async function health({
  ready = true,
  enabled = false,
  connected = false,
  routingError = undefined as string | undefined,
} = {}) {
  const app = express();
  app.use(
    createHealthRoutes({
      network: {},
      simulationController: {
        getStatus: () => ({ ready, routingError }),
      } as HealthContext["simulationController"],
      adapterSync: { isEnabled: () => enabled, isConnected: () => connected },
    })
  );
  return request(app).get("/health");
}

describe("GET /health", () => {
  it("should return 200 with ok status", async () => {
    const res = await health();
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });

  it("should include uptime as a number", async () => {
    const res = await health();
    expect(typeof res.body.uptime).toBe("number");
    expect(res.body.uptime).toBeGreaterThanOrEqual(0);
  });

  it("should report subsystems", async () => {
    const res = await health();
    expect(res.body.subsystems).toEqual({
      roadNetwork: true,
      simulation: true,
      pathfinding: true,
    });
  });

  it("says that no route can be planned, but not where the bundle was looked for", async () => {
    const res = await health({ routingError: "worker bundle not found at /srv/app/worker.cjs" });
    expect(res.status).toBe(200);
    expect(res.body.subsystems).toMatchObject({ simulation: true, pathfinding: false });
    expect(res.text).not.toContain("/srv/app");
  });

  it("should report simulation not ready when controller says so", async () => {
    const res = await health({ ready: false });
    expect(res.body.subsystems.simulation).toBe(false);
  });

  it("tells no adapter, an adapter that is down and one that answers apart", async () => {
    expect((await health()).body).toMatchObject({
      adapterConfigured: false,
      adapterConnected: false,
    });
    expect((await health({ enabled: true })).body).toMatchObject({
      adapterConfigured: true,
      adapterConnected: false,
    });
    expect((await health({ enabled: true, connected: true })).body).toMatchObject({
      adapterConfigured: true,
      adapterConnected: true,
    });
  });
});
