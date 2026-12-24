import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CreateJobRequest,
  DirectionResult,
  JobDTO,
  PlannedStop,
  VehicleDTO,
} from "@moveet/shared-types";
import { JobManager } from "../modules/JobManager";
import { FakeFleet, place, vehicle } from "./fixtures/fakeFleet";
import { STALE_ROUTE_ERROR, SUPERSEDED_ROUTE_ERROR } from "../modules/RouteManager";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

describe("vehicle plans", () => {
  let fleet: FakeFleet;
  let jobs: JobManager;
  let updates: JobDTO[];
  let names: Map<string, string>;

  function setup(...roster: VehicleDTO[]): void {
    jobs?.dispose();
    fleet = new FakeFleet(roster);
    let next = 0;
    jobs = new JobManager(
      fleet,
      { slaSeconds: 36_000, pickupDwellSeconds: 30 },
      { newId: () => `${++next}000-job` }
    );
    updates = [];
    names = new Map();
    jobs.on("job:updated", (job: JobDTO) => updates.push(job));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    setup(vehicle("v", 0));
  });

  afterEach(() => {
    jobs.dispose();
    vi.useRealTimers();
  });

  async function create(name: string, request: Partial<CreateJobRequest>): Promise<JobDTO> {
    const job = await jobs.createJob({
      pickup: place(1),
      dropoff: place(5),
      strategy: "insertion",
      ...request,
    });
    names.set(job.id, name);
    return job;
  }

  const get = (job: JobDTO) => jobs.getJob(job.id)!;
  const text = (stops: readonly PlannedStop[] = []) =>
    stops.map((s) => `${s.kind[0]}${names.get(s.jobId)}`).join(" ");
  const planOf = (id: string) => text(jobs.planOf(id)?.stops);
  const lastTrip = () => fleet.calls.at(-1)!;

  it("learns from the routes it gets how much longer roads are than a straight line", async () => {
    expect(jobs.planningDetour()).toBe(1.3);
    // 1 km there and 4 km on, each a road of 6 km.
    fleet.legKm = 6;
    await create("a", {});
    expect(jobs.planningDetour()).toBeCloseTo((1.3 * 5 + 12) / (5 + 5), 2);
    // Another job re-routes the first one too. Only what is new counts.
    fleet.legKm = 100;
    await create("b", { pickup: place(1), dropoff: place(5) });
    expect(jobs.planningDetour()).toBeGreaterThan(1.8);
    const before = jobs.planningDetour();
    jobs.cancelJob(jobs.getJobs()[1].id);
    expect(jobs.planningDetour()).toBe(before);
    jobs.reset();
    expect(jobs.planningDetour()).toBe(1.3);
  });

  describe("capacity", () => {
    it("never picks a vehicle the job does not fit in", async () => {
      setup(vehicle("small", 1), vehicle("large", 9));
      fleet.capacities.set("small", 1);
      const job = await create("a", { demand: 3, strategy: "nearest" });
      expect(job).toMatchObject({ vehicleId: "large", demand: 3 });
    });

    it("says why when no vehicle is large enough", async () => {
      const job = await create("a", { demand: 9, strategy: "best_eta" });
      expect(job.status).toBe("pending");
      expect(job.error).toBe("No vehicle can carry a demand of 9 (the largest capacity is 4)");
      expect((await create("b", { demand: 9 })).error).toBe(job.error);
    });

    it("fails a job given to a named vehicle it does not fit in", async () => {
      const job = await create("a", { demand: 5, vehicleId: "v" });
      expect(job.status).toBe("failed");
      expect(job.error).toBe("Unit v carries up to 4, the job needs 5");
    });

    it("reports what is on board", async () => {
      await create("a", { demand: 2 });
      await create("b", { demand: 1, pickup: place(2) });
      expect(jobs.loadOf("v")).toBe(0);
      fleet.arrive("v");
      expect(jobs.loadOf("v")).toBe(2);
      vi.advanceTimersByTime(30_000);
      fleet.arrive("v");
      expect(jobs.loadOf("v")).toBe(3);
      expect(jobs.loadOf("nobody")).toBe(0);
    });
  });

  describe("several jobs on one vehicle", () => {
    it("adds a job to a route already being driven", async () => {
      const a = await create("a", {});
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      expect(planOf("v")).toBe("pa pb da db");
      expect(lastTrip().labels).toEqual([
        `${a.reference} pickup`,
        `${b.reference} pickup`,
        `${a.reference} dropoff`,
        `${b.reference} dropoff`,
      ]);
      expect(b).toMatchObject({ status: "en_route", vehicleId: "v", dispatchedBy: "insertion" });
      expect(get(a).dropoff.sequence).toBe(3);
    });

    it("counts the service at the stops before in a job's ETAs", async () => {
      await create("a", { dropoff: place(5, { serviceSeconds: 45 }) });
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      expect(planOf("v")).toBe("pa pb da db");
      // Drive, 30 s at a's pickup, drive.
      expect(b.etaToPickupSeconds).toBe(90 + 30 + 90);
      // Then 30 s at its own pickup, drive, 45 s at a's dropoff, drive.
      expect(b.etaToDropoffSeconds).toBe(210 + 30 + 90 + 45 + 90);
    });

    it("counts the wait for a stop that opens later", async () => {
      const job = await create("a", { pickup: place(1, { window: { startSeconds: 600 } }) });
      expect(job.etaToPickupSeconds).toBe(90);
      expect(job.etaToDropoffSeconds).toBe(600 + 30 + 90);
    });

    it("starts from the end of the service the vehicle is in", async () => {
      await create("a", {});
      fleet.arrive("v");
      vi.advanceTimersByTime(10_000);
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      expect(planOf("v")).toBe("pb da db");
      expect(b.etaToPickupSeconds).toBe(20 + 90);
    });

    it("carries both jobs through to the end", async () => {
      const a = await create("a", {});
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      fleet.arrive("v");
      expect(get(a).status).toBe("on_scene");
      expect(get(b).status).toBe("en_route");
      vi.advanceTimersByTime(30_000);
      expect(get(a).status).toBe("transporting");
      fleet.arrive("v");
      vi.advanceTimersByTime(30_000);
      fleet.arrive("v");
      expect(get(a).status).toBe("complete");
      expect(get(b).status).toBe("transporting");
      expect(jobs.isVehicleBusy("v")).toBe(true);
      fleet.arrive("v");
      expect(get(b).status).toBe("complete");
      expect(jobs.isVehicleBusy("v")).toBe(false);
    });

    it("tells clients when another job's stops move", async () => {
      const a = await create("a", {});
      updates = [];
      await create("b", { pickup: place(0.5), dropoff: place(0.8) });
      expect(planOf("v")).toBe("pb db pa da");
      expect(updates.filter((u) => u.id === a.id).at(-1)?.pickup.sequence).toBe(3);
    });

    it("keeps nearest and best_eta to one job per vehicle", async () => {
      await create("a", {});
      const b = await create("b", { strategy: "nearest" });
      expect(b).toMatchObject({ status: "pending", error: "Waiting for an available vehicle" });
    });

    it("drives on without a cancelled job", async () => {
      const a = await create("a", {});
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      jobs.cancelJob(a.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(planOf("v")).toBe("pb db");
      expect(lastTrip().labels).toHaveLength(2);
      expect(get(b).status).toBe("en_route");
    });

    it("moves one of two jobs to another vehicle", async () => {
      setup(vehicle("v", 0), vehicle("w", 90));
      const a = await create("a", {});
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      await jobs.reassignJob(b.id, { vehicleId: "w" });
      expect(planOf("v")).toBe("pa da");
      expect(planOf("w")).toBe("pb db");
      expect(fleet.trips.get("v")?.waypoints).toHaveLength(2);
      expect(get(a).status).toBe("en_route");
    });

    it("fails what is on board and re-queues the rest when the vehicle is taken away", async () => {
      const a = await create("a", {});
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      fleet.arrive("v");
      fleet.emit("direction", { vehicleId: "v", reason: "dispatch" });
      expect(get(a)).toMatchObject({
        status: "failed",
        error: "Vehicle was re-dispatched mid-trip; the load was not delivered",
      });
      expect(get(b)).toMatchObject({
        status: "pending",
        error: "Vehicle was re-dispatched before pickup; job re-queued",
      });
      expect(jobs.isVehicleBusy("v")).toBe(false);
    });
  });

  describe("while a new route is searched", () => {
    function hold(): (outcome?: Partial<DirectionResult>) => void {
      const waiting: ((outcome?: Partial<DirectionResult>) => void)[] = [];
      fleet.answer = () => new Promise((resolve) => waiting.push(resolve));
      return (outcome) => {
        fleet.answer = () => undefined;
        for (const land of waiting) land(outcome);
      };
    }

    it("does not go back to a stop reached meanwhile", async () => {
      const a = await create("a", {});
      const land = hold();
      const creating = create("b", { pickup: place(2), dropoff: place(6) });
      await vi.advanceTimersByTimeAsync(0);
      fleet.arrive("v");
      expect(get(a).status).toBe("on_scene");
      fleet.answer = () => undefined;
      const calls = fleet.calls.length;
      land();
      await creating;
      expect(calls).toBeGreaterThan(2);
      expect(planOf("v")).toBe("pb da db");
      expect(jobs.planOf("v")?.stops).toHaveLength(3);
    });

    it("keeps the old route when the new one does not exist", async () => {
      const a = await create("a", {});
      fleet.answer = () => ({ failedWaypoint: 1 });
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      expect(b).toMatchObject({ status: "pending", error: "No route" });
      expect(planOf("v")).toBe("pa da");
      expect(get(a)).toMatchObject({ status: "en_route", vehicleId: "v" });
      fleet.arrive("v");
      vi.advanceTimersByTime(30_000);
      fleet.arrive("v");
      expect(get(a).status).toBe("complete");
    });

    it("gives back a job whose dispatch lost to another one", async () => {
      fleet.answer = () => ({ error: SUPERSEDED_ROUTE_ERROR });
      const a = await create("a", {});
      expect(a.status).toBe("pending");
      fleet.answer = () => undefined;
      await jobs.sweep();
      expect(get(a)).toMatchObject({ status: "en_route", vehicleId: "v" });
    });

    it("gives back every job of a vehicle that was relocated", async () => {
      const a = await create("a", {});
      fleet.answer = () => ({ error: STALE_ROUTE_ERROR });
      const b = await create("b", { pickup: place(2), dropoff: place(6) });
      expect(get(a).status).toBe("pending");
      expect(b.status).toBe("pending");
      expect(jobs.planOf("v")).toBeUndefined();
    });

    it("treats a search that throws like one that found nothing", async () => {
      fleet.answer = () => {
        throw new Error("worker gone");
      };
      expect(await create("a", {})).toMatchObject({ status: "pending", error: "worker gone" });
    });
  });

  describe("time windows and service time", () => {
    it("waits at the pickup until the window opens", async () => {
      const a = await create("a", {
        pickup: place(1, { window: { startSeconds: 600, endSeconds: 900 }, serviceSeconds: 60 }),
      });
      expect(a.pickup.window).toEqual({
        start: a.createdAt + 600_000,
        end: a.createdAt + 900_000,
      });
      expect(lastTrip().waypoints[0]).toMatchObject({
        dwellTime: 60,
        notBefore: a.createdAt + 600_000,
      });
      vi.advanceTimersByTime(100_000);
      fleet.arrive("v");
      expect(get(a).pickup).toMatchObject({
        arrivedAt: a.createdAt + 100_000,
        waitSeconds: 500,
        lateSeconds: 0,
      });
      expect(jobs.planOf("v")?.serviceEndsAt).toBe(a.createdAt + 660_000);
      vi.advanceTimersByTime(559_000);
      expect(get(a).status).toBe("on_scene");
      vi.advanceTimersByTime(1000);
      expect(get(a).status).toBe("transporting");
      expect(get(a).pickup.departedAt).toBe(a.createdAt + 660_000);
    });

    it("records how late a vehicle arrives and serves the stop anyway", async () => {
      const a = await create("a", { dropoff: place(5, { window: { endSeconds: 120 } }) });
      fleet.arrive("v");
      vi.advanceTimersByTime(200_000);
      fleet.arrive("v");
      expect(get(a)).toMatchObject({ status: "complete", dropoff: { lateSeconds: 80 } });
    });

    it("completes a job when the dropoff has been served", async () => {
      const a = await create("a", { dropoff: place(5, { serviceSeconds: 45 }) });
      fleet.arrive("v");
      vi.advanceTimersByTime(30_000);
      fleet.arrive("v");
      expect(get(a).status).toBe("transporting");
      expect(jobs.isVehicleBusy("v")).toBe(true);
      vi.advanceTimersByTime(45_000);
      expect(get(a).status).toBe("complete");
      expect(jobs.isVehicleBusy("v")).toBe(false);
    });

    it("finishes a delivery under way even when the vehicle is sent elsewhere", async () => {
      const a = await create("a", { dropoff: place(5, { serviceSeconds: 45 }) });
      fleet.arrive("v");
      vi.advanceTimersByTime(30_000);
      fleet.arrive("v");
      fleet.emit("direction", { vehicleId: "v", reason: "dispatch" });
      vi.advanceTimersByTime(45_000);
      expect(get(a).status).toBe("complete");
    });

    it("hands out copies, so a listener cannot change a job", async () => {
      const a = await create("a", { pickup: place(1, { window: { startSeconds: 5 } }) });
      a.pickup.label = "changed";
      updates[0].pickup.window!.start = 0;
      expect(get(a).pickup.label).toBeUndefined();
      expect(get(a).pickup.window?.start).toBe(a.createdAt + 5000);
    });
  });

  it("uses the default strategy, or the forced one for every job nobody is named for", async () => {
    setup(vehicle("v", 0), vehicle("w", 90));
    jobs.setStrategy({ default: "insertion" });
    expect((await create("a", { strategy: undefined })).strategy).toBe("insertion");
    expect((await create("b", { strategy: "nearest" })).strategy).toBe("nearest");
    jobs.setStrategy({ force: "insertion" });
    expect((await create("c", { strategy: "nearest" })).strategy).toBe("insertion");
    expect((await create("d", { vehicleId: "w" })).strategy).toBe("manual");
  });

  it("refuses the external strategy when no dispatcher is configured", async () => {
    await expect(create("a", { strategy: "external" })).rejects.toThrow(
      "No external dispatcher is configured"
    );
    expect(jobs.getJobs()).toEqual([]);
  });
});
