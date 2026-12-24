import { describe, expect, it } from "vitest";
import type { JobDTO } from "@moveet/shared-types";
import { DispatchMetrics, noUse } from "../modules/dispatch/DispatchMetrics";
import { addUse, fleetUse, summariseJobs } from "../modules/scenario/jobMetrics";
import type { Edge, Vehicle } from "../types";

/** A straight road of one edge per km. */
const EDGES = Array.from({ length: 5 }, (_, i) => {
  const node = (n: number) => ({ id: String(n), coordinates: [0, n / 111.19] });
  return { id: `e${i}`, distance: 1, start: node(i), end: node(i + 1) } as unknown as Edge;
});

/** A car (cruises at 40 km/h) `km` along the road. */
const at = (km: number) =>
  ({
    id: "v",
    type: "car",
    currentEdge: EDGES[Math.floor(km)],
    progress: km - Math.floor(km),
  }) as Vehicle;

function setup() {
  const state = { busy: true, load: 0, serviceEndsAt: undefined as number | undefined };
  const metrics = new DispatchMetrics({
    isVehicleBusy: () => state.busy,
    loadOf: () => state.load,
    planOf: () => (state.busy ? { serviceEndsAt: state.serviceEndsAt } : undefined),
  });
  return { state, metrics, step: (km: number, ms = 60_000) => metrics.step([at(km)], ms) };
}

describe("DispatchMetrics", () => {
  it("splits distance into empty, loaded and without a job", () => {
    const { state, metrics, step } = setup();
    step(0);
    step(0.5);
    state.load = 1;
    step(1.2);
    state.busy = false;
    step(1.3);
    const use = metrics.totals();
    expect(use.emptyKm).toBeCloseTo(0.5);
    expect(use.loadedKm).toBeCloseTo(0.7, 3);
    expect(use.otherKm).toBeCloseTo(0.1);
    expect(use).toMatchObject({ busySeconds: 180, vehicleSeconds: 240 });
    expect(fleetUse(use)).toMatchObject({ utilisation: 0.75 });
    expect(fleetUse(use).jobKm).toBeCloseTo(1.2, 3);
    metrics.reset();
    expect(metrics.totals()).toEqual(noUse());
  });

  it("does not count a relocation as driving", () => {
    const { metrics, step } = setup();
    step(0, 1000);
    step(4, 1000);
    expect(metrics.totals().emptyKm).toBe(0);
  });

  it("learns what share of the cruise speed the fleet makes good", () => {
    const { state, metrics, step } = setup();
    expect(metrics.pace()).toBe(0.5);
    // A minute per 200 m is 12 km/h, 0.3 of the car's 40.
    for (let i = 0; i <= 20; i++) step(i * 0.2);
    expect(metrics.pace()).toBeCloseTo((0.3 * 1200 + 300) / 1800, 2);
    const before = metrics.pace();
    // Standing at a stop says nothing about the roads.
    state.serviceEndsAt = 1;
    step(4);
    expect(metrics.pace()).toBe(before);
    metrics.reset();
    expect(metrics.pace()).toBe(0.5);
  });

  it("adds up what a counter gained, also when it was reset in between", () => {
    const use = (km: number) => ({ ...noUse(), loadedKm: km });
    const sum = addUse(use(1), use(5), use(3));
    expect(sum.loadedKm).toBe(3);
    expect(addUse(sum, use(2), use(5)).loadedKm).toBe(5);
  });
});

describe("summariseJobs", () => {
  const job = (over: Partial<JobDTO>) =>
    ({
      status: "complete",
      strategy: "nearest",
      createdAt: 1000,
      slaBreached: false,
      pickup: { position: [0, 0] },
      dropoff: { position: [0, 0] },
      ...over,
    }) as JobDTO;
  const stop = (over: Partial<JobDTO["pickup"]>) => ({
    position: [0, 0] as [number, number],
    ...over,
  });

  it("counts late jobs once, whichever limit they missed", () => {
    const { late, slaBreached } = summariseJobs(
      [
        job({}),
        job({ slaBreached: true, dropoff: stop({ lateSeconds: 5 }) }),
        job({ pickup: stop({ lateSeconds: 1 }) }),
        job({ dropoff: stop({ lateSeconds: 0 }) }),
      ],
      0
    );
    expect({ late, slaBreached }).toEqual({ late: 2, slaBreached: 1 });
  });

  it("measures the wait from when a job could be served, to the end of the run if it never was", () => {
    const { pickupWaitSeconds } = summariseJobs(
      [
        job({ pickup: stop({ arrivedAt: 61_000 }), pickedUpAt: 91_000 }),
        job({ pickup: stop({ window: { start: 41_000 }, arrivedAt: 11_000 }), pickedUpAt: 71_000 }),
        job({ status: "pending" }),
        job({ status: "cancelled" }),
      ],
      101_000
    );
    expect(pickupWaitSeconds).toEqual([60, 0, 100]);
  });

  it("counts external jobs somebody else assigned", () => {
    const { fallback } = summariseJobs(
      [
        job({ strategy: "external", dispatchedBy: "nearest" }),
        job({ strategy: "external", dispatchedBy: "external" }),
        job({ strategy: "external", status: "pending" }),
        job({ strategy: "nearest", dispatchedBy: "nearest" }),
      ],
      0
    );
    expect(fallback).toBe(1);
  });
});
