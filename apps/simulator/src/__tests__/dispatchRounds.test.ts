import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobDTO, VehicleDTO } from "@moveet/shared-types";
import { DispatchError } from "../modules/dispatch/ExternalDispatcher";
import { DispatchRounds, type FallbackStrategy } from "../modules/dispatch/DispatchRounds";
import { dispatchAnswerSchema, type DispatchSnapshot } from "../modules/dispatch/protocol";
import { JobManager } from "../modules/JobManager";
import { SUPERSEDED_ROUTE_ERROR } from "../modules/RouteManager";
import { wallTimers } from "../utils/timers";
import { FakeFleet, place, vehicle } from "./fixtures/fakeFleet";

vi.mock("../utils/logger", () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const INTERVAL_MS = 30_000;

describe("external dispatch rounds", () => {
  let fleet: FakeFleet;
  let jobs: JobManager;
  let rounds: DispatchRounds;
  let asked: DispatchSnapshot[];
  /** What the dispatcher answers. */
  let answer: (snapshot: DispatchSnapshot) => unknown;

  function setup(fallback: FallbackStrategy, ...roster: VehicleDTO[]): void {
    rounds?.dispose();
    jobs?.dispose();
    fleet = new FakeFleet(roster);
    jobs = new JobManager(fleet, { slaSeconds: 3600, pickupDwellSeconds: 0 });
    asked = [];
    rounds = new DispatchRounds({
      jobs,
      timers: wallTimers,
      ask: async (snapshot) => {
        asked.push(snapshot);
        return dispatchAnswerSchema.parse({ version: 1, ...((await answer(snapshot)) as object) });
      },
      fallback,
      intervalMs: INTERVAL_MS,
    });
    jobs.setExternal(rounds);
    jobs.setStrategy({ default: "external" });
  }

  /** Everything to the first vehicle. */
  const firstVehicle = ({ jobs: open, vehicles }: DispatchSnapshot) => ({
    assignments: open
      .filter((job) => job.status === "pending")
      .map((job) => ({ jobId: job.id, vehicleId: vehicles[0].id })),
  });
  const down = () => {
    throw new DispatchError("unreachable", "The dispatcher could not be reached");
  };

  beforeEach(() => {
    vi.useFakeTimers();
    answer = firstVehicle;
    setup("nearest", vehicle("v", 0), vehicle("w", 90));
  });

  afterEach(() => {
    rounds.dispose();
    jobs.dispose();
    vi.useRealTimers();
  });

  const create = (more = {}) => jobs.createJob({ pickup: place(1), dropoff: place(5), ...more });
  const get = (job: JobDTO) => jobs.getJob(job.id)!;
  /** Lets due rounds run to the end. */
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  it("asks once for jobs that arrive together and carries out the answer", async () => {
    const a = await create({ demand: 2 });
    const b = await create({ pickup: place(2, { window: { endSeconds: 60 } }) });
    expect(a.status).toBe("pending");
    await settle(1);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      version: 1,
      requestId: "round-1",
      jobs: [
        { id: a.id, status: "pending", demand: 2, assignable: true, deadline: a.slaDeadline },
        { id: b.id, pickup: { window: { end: b.createdAt + 60_000 }, done: false } },
      ],
      vehicles: [
        { id: "v", type: "car", capacity: 4, load: 0, available: true, speedKmh: 40, stops: [] },
        { id: "w" },
      ],
    });
    expect(asked[0].timeMs).toBe(new Date(asked[0].time).getTime());
    for (const job of [a, b]) {
      expect(get(job)).toMatchObject({
        status: "en_route",
        vehicleId: "v",
        dispatchedBy: "external",
      });
    }
    expect(jobs.planOf("v")?.stops).toHaveLength(4);
    expect(rounds.getStats()).toEqual({ rounds: 1, failures: {}, rejections: {}, fallbackJobs: 0 });
    expect(rounds.getLatencies()).toHaveLength(1);
  });

  it("lets the dispatcher re-plan on its interval until everything is picked up", async () => {
    const a = await create();
    await settle(1);
    answer = ({ jobs: [job] }) => ({ assignments: [{ jobId: job.id, vehicleId: "w" }] });
    await settle(INTERVAL_MS);
    expect(asked).toHaveLength(2);
    expect(asked[1].vehicles[0].stops.map((s) => s.kind)).toEqual(["pickup", "dropoff"]);
    expect(get(a)).toMatchObject({ vehicleId: "w", status: "en_route" });
    expect(jobs.isVehicleBusy("v")).toBe(false);

    fleet.arrive("w");
    await settle(INTERVAL_MS * 3);
    expect(asked).toHaveLength(2);
  });

  it("takes a job back when the plan leaves it out", async () => {
    const a = await create();
    await settle(1);
    answer = () => ({
      plans: [{ vehicleId: "v", stops: [] }],
      unassigned: [{ jobId: a.id, reason: "waiting for a consolidation" }],
    });
    await settle(INTERVAL_MS);
    expect(get(a)).toMatchObject({
      status: "pending",
      error: "Left waiting by the dispatcher: waiting for a consolidation",
    });
  });

  it("asks again as soon as a vehicle is free for a waiting job", async () => {
    await create();
    await settle(1);
    answer = () => ({});
    const b = await create();
    await settle(1);
    expect(get(b).error).toBe("Left waiting by the dispatcher");
    fleet.arrive("v");
    await settle(1);
    const before = asked.length;
    answer = firstVehicle;
    fleet.arrive("v");
    await settle(1);
    expect(asked).toHaveLength(before + 1);
    expect(get(b).status).toBe("en_route");
  });

  it.each(["nearest", "insertion", "best_eta"] as const)(
    "falls back to %s when the dispatcher fails, and counts it",
    async (fallback) => {
      setup(fallback, vehicle("v", 0), vehicle("w", 90));
      answer = down;
      const a = await create();
      await settle(1);
      expect(get(a)).toMatchObject({
        status: "en_route",
        vehicleId: "v",
        strategy: "external",
        dispatchedBy: fallback,
      });
      expect(rounds.getStats()).toEqual({
        rounds: 1,
        failures: { unreachable: 1 },
        rejections: {},
        fallbackJobs: 1,
        lastError: "The dispatcher could not be reached",
      });
    }
  );

  it("leaves jobs waiting without a fallback and tries again later", async () => {
    setup("none", vehicle("v", 0));
    answer = down;
    const a = await create();
    await settle(1);
    expect(get(a)).toMatchObject({
      status: "pending",
      error: "The dispatcher could not be reached",
    });
    answer = firstVehicle;
    await settle(INTERVAL_MS);
    expect(get(a).status).toBe("en_route");
  });

  it("tells a job why its plan was refused, and gives up after three refusals", async () => {
    const a = await create({ demand: 5 });
    fleet.capacities.set("w", 5);
    await settle(1);
    const reason =
      "Unit v would carry more than its capacity of 4 after this pickup (the job needs 5)";
    expect(get(a)).toMatchObject({
      status: "pending",
      error: `Dispatcher's plan rejected: ${reason}`,
    });
    await settle(INTERVAL_MS);
    expect(get(a).status).toBe("pending");
    await settle(INTERVAL_MS);
    expect(get(a)).toMatchObject({ vehicleId: "w", dispatchedBy: "nearest" });
    expect(rounds.getStats()).toMatchObject({
      rejections: { over_capacity: 3 },
      fallbackJobs: 1,
      lastError: `${a.reference}: ${reason}`,
    });
  });

  it("counts a plan with no road to it as refused", async () => {
    setup("none", vehicle("v", 0));
    fleet.answer = () => ({ failedWaypoint: 0 });
    const a = await create();
    await settle(5000);
    expect(get(a).status).toBe("pending");
    // Tried at once twice more, then only on the interval.
    expect(rounds.getStats().rejections).toEqual({ unroutable: 3 });
    await settle(INTERVAL_MS);
    expect(asked).toHaveLength(4);
  });

  it("counts the jobs still waiting because their plan was refused", async () => {
    setup("none", vehicle("v", 0));
    const tooBig = await create({ demand: 5 });
    const fits = await create();
    await settle(1);
    expect(get(tooBig).status).toBe("pending");
    expect(get(fits).status).toBe("en_route");
    expect(rounds.getStats().refusedJobs).toBe(1);

    // Left out on purpose is a decision, not a refusal.
    answer = () => ({ unassigned: [{ jobId: tooBig.id, reason: "too big" }] });
    await settle(INTERVAL_MS);
    expect(rounds.getStats()).not.toHaveProperty("refusedJobs");
  });

  it("forgets a refusal once the job has a vehicle", async () => {
    setup("none", vehicle("v", 0), vehicle("w", 90));
    fleet.capacities.set("w", 5);
    const a = await create({ demand: 5 });
    await settle(1);
    expect(rounds.getStats().refusedJobs).toBe(1);
    answer = ({ jobs: [job] }) => ({ assignments: [{ jobId: job.id, vehicleId: "w" }] });
    await settle(INTERVAL_MS);
    expect(get(a).vehicleId).toBe("w");
    expect(rounds.getStats()).not.toHaveProperty("refusedJobs");
  });

  it("does not blame the dispatcher for a vehicle taken by somebody else", async () => {
    fleet.answer = () => {
      fleet.answer = () => undefined;
      return { error: SUPERSEDED_ROUTE_ERROR };
    };
    const a = await create();
    await settle(5);
    expect(get(a).status).toBe("en_route");
    expect(rounds.getStats().rejections).toEqual({});
  });

  it("asks one question at a time", async () => {
    let land: (value: unknown) => void = () => undefined;
    answer = () => new Promise((resolve) => (land = resolve));
    const a = await create();
    await settle(1);
    const decision = rounds.decision;
    expect(decision).not.toBeNull();
    const b = await create();
    await settle(INTERVAL_MS * 2);
    expect(asked).toHaveLength(1);
    answer = firstVehicle;
    land(firstVehicle(asked[0]));
    await decision;
    expect(rounds.decision).toBeNull();
    await settle(1);
    expect(asked).toHaveLength(2);
    expect([get(a).status, get(b).status]).toEqual(["en_route", "en_route"]);
  });

  it("ignores an answer about a run that was reset", async () => {
    let land: (value: unknown) => void = () => undefined;
    answer = () => new Promise((resolve) => (land = resolve));
    await create();
    await settle(1);
    jobs.reset();
    land(firstVehicle(asked[0]));
    await settle(INTERVAL_MS);
    expect(fleet.calls).toEqual([]);
    expect(rounds.getStats().rounds).toBe(0);
  });

  it("shows but does not hand over jobs of other strategies", async () => {
    const mine = await create({ strategy: "nearest" });
    await create();
    await settle(1);
    expect(asked[0].jobs.find((job) => job.id === mine.id)).toMatchObject({
      assignable: false,
      vehicleId: "v",
    });
  });
});
