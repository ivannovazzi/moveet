import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/utils/client", () => ({
  default: { findNode: vi.fn(), batchDirection: vi.fn() },
}));

import client from "@/utils/client";
import { describeSendOutcome, sendVehicles } from "./sendVehicles";

const findNode = vi.mocked(client.findNode);
const batchDirection = vi.mocked(client.batchDirection);

const okFor = (body: { id: string }[]) => ({
  data: {
    status: "direction",
    results: body.map(({ id }) => ({ vehicleId: id, status: "ok" as const })),
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  findNode.mockResolvedValue({ data: [36.81, -1.28] });
  batchDirection.mockImplementation(async (body) => okFor(body) as never);
});

describe("sendVehicles", () => {
  it("sends each vehicle to the road node nearest the point", async () => {
    const outcome = await sendVehicles([36.8, -1.3], ["v1", "v2"]);

    expect(findNode).toHaveBeenCalledWith([36.8, -1.3]);
    expect(batchDirection).toHaveBeenCalledWith([
      { id: "v1", lat: -1.28, lng: 36.81 },
      { id: "v2", lat: -1.28, lng: 36.81 },
    ]);
    expect(outcome).toEqual({ sent: ["v1", "v2"], failed: [] });
  });

  it("splits a large fleet into requests the simulator accepts", async () => {
    const ids = Array.from({ length: 230 }, (_, i) => `v${i}`);
    const outcome = await sendVehicles([36.8, -1.3], ids);

    expect(batchDirection.mock.calls.map(([body]) => body.length)).toEqual([100, 100, 30]);
    expect(outcome.sent).toEqual(ids);
  });

  it("fails every vehicle when no road is found near the point", async () => {
    findNode.mockResolvedValue({ data: undefined, error: "Failed to fetch" });
    const outcome = await sendVehicles([36.8, -1.3], ["v1"]);

    expect(batchDirection).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      sent: [],
      failed: [{ vehicleId: "v1", error: "Failed to fetch" }],
    });
  });

  it("keeps the vehicles that had a route apart from those that had none", async () => {
    batchDirection.mockResolvedValue({
      data: {
        status: "direction",
        results: [
          { vehicleId: "v1", status: "ok" },
          { vehicleId: "v2", status: "error", error: "No route found" },
        ],
      },
    });
    expect(await sendVehicles([36.8, -1.3], ["v1", "v2"])).toEqual({
      sent: ["v1"],
      failed: [{ vehicleId: "v2", error: "No route found" }],
    });
  });

  it("reports a refused request against its own vehicles only", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `v${i}`);
    batchDirection.mockResolvedValueOnce({ data: undefined, error: "Validation failed" });
    const outcome = await sendVehicles([36.8, -1.3], ids);

    expect(outcome.sent).toEqual(["v100"]);
    expect(outcome.failed).toHaveLength(100);
    expect(outcome.failed[0].error).toBe("Validation failed");
  });
});

describe("describeSendOutcome", () => {
  const failed = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ vehicleId: `f${i}`, error: "No route found" }));

  it("names a single vehicle and where it went", () => {
    expect(describeSendOutcome({ sent: ["v1"], failed: [] }, "Truck-1", "Moi Avenue")).toEqual({
      ok: true,
      message: "Truck-1 sent to Moi Avenue",
    });
  });

  it("says why a single vehicle did not go", () => {
    expect(describeSendOutcome({ sent: [], failed: failed(1) }, "Truck-1", "this point")).toEqual({
      ok: false,
      message: "Could not send Truck-1 to this point: No route found",
    });
  });

  it("does not say a vehicle stayed behind when nobody answered in time", async () => {
    const error = "POST /direction: request timed out; it may still have been carried out";
    batchDirection.mockResolvedValue({ data: undefined, error, unconfirmed: true });
    const outcome = await sendVehicles([36.8, -1.3], ["v1", "v2"]);
    expect(describeSendOutcome(outcome, "Truck-1", "this point").message).toBe(error);
    expect(describeSendOutcome(outcome, undefined, "this point").message).toBe(
      `0 of 2 vehicles sent to this point. 2 not confirmed: ${error}`
    );
  });

  it("counts a fleet, and what stayed behind", () => {
    expect(
      describeSendOutcome({ sent: ["a", "b"], failed: [] }, undefined, "this point").message
    ).toBe("2 vehicles sent to this point");
    expect(
      describeSendOutcome({ sent: ["a"], failed: failed(2) }, undefined, "this point")
    ).toEqual({
      ok: false,
      message: "1 of 3 vehicles sent to this point. 2 failed: No route found",
    });
  });
});
