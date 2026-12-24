import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { JobDTO, PlannedStop } from "@moveet/shared-types";
import { ExternalDispatcher } from "../modules/dispatch/ExternalDispatcher";
import { dispatchAnswerSchema, type DispatchSnapshot } from "../modules/dispatch/protocol";
import { checkPlans, type PlanningVehicle } from "../modules/dispatch/validatePlans";

// ─── Checking an answer ─────────────────────────────────────────────

const stops = (text: string): PlannedStop[] =>
  text
    .split(" ")
    .filter(Boolean)
    .map((label) => ({ jobId: label.slice(1), kind: label[0] === "p" ? "pickup" : "dropoff" }));
const text = (list: PlannedStop[] = []) => list.map((s) => `${s.kind[0]}${s.jobId}`).join(" ");

describe("checkPlans", () => {
  function check(
    answer: { plans?: Record<string, string>; assignments?: Record<string, string> },
    setup: {
      jobs?: Record<string, Partial<JobDTO>>;
      vehicles?: Record<string, Partial<Omit<PlanningVehicle, "stops">> & { stops?: string }>;
      /** Stops that were done already when the dispatcher was asked. */
      doneBefore?: string;
    } = {}
  ) {
    const jobs = new Map(
      Object.entries({ a: {}, b: {}, c: {}, ...setup.jobs }).map(([id, over]) => [
        id,
        {
          id,
          reference: id.toUpperCase(),
          status: "pending",
          strategy: "external",
          pickup: { position: [0, 0] },
          dropoff: { position: [0, 0] },
          ...over,
        } as JobDTO,
      ])
    );
    const vehicles = new Map(
      Object.entries<NonNullable<typeof setup.vehicles>[string]>({
        v: {},
        w: {},
        ...setup.vehicles,
      }).map(([id, over]) => [
        id,
        {
          name: `Unit ${id}`,
          available: true,
          capacity: 2,
          ...over,
          stops: stops(over.stops ?? ""),
        },
      ])
    );
    const doneBefore = stops(setup.doneBefore ?? "");
    const { plans, rejected } = checkPlans(
      dispatchAnswerSchema.parse({
        version: 1,
        plans: Object.entries(answer.plans ?? {}).map(([vehicleId, list]) => ({
          vehicleId,
          stops: stops(list),
        })),
        assignments: Object.entries(answer.assignments ?? {}).map(([jobId, vehicleId]) => ({
          jobId,
          vehicleId,
        })),
      }),
      {
        vehicles,
        jobs,
        isAssignable: (job) =>
          job.strategy === "external" && !["on_scene", "transporting"].includes(job.status),
        wasOpen: (stop) => !doneBefore.some((d) => d.jobId === stop.jobId && d.kind === stop.kind),
      }
    );
    return {
      plans: Object.fromEntries([...plans].map(([id, list]) => [id, text(list)])),
      rejected: Object.fromEntries([...rejected].map(([id, { code }]) => [id, code])),
      reasons: [...rejected.values()].map(({ reason }) => reason),
    };
  }

  const onBoardV = { status: "transporting", vehicleId: "v" } as const;

  it("accepts interleaved stops", () => {
    expect(check({ plans: { v: "pa pb da db", w: "pc dc" } })).toMatchObject({
      plans: { v: "pa pb da db", w: "pc dc" },
      rejected: {},
    });
  });

  it("appends an assignment to what the vehicle has, or is about to get", () => {
    const setup = {
      jobs: { a: { status: "en_route", vehicleId: "v" } as const },
      vehicles: { v: { stops: "pa da" } },
    };
    expect(check({ assignments: { b: "v" } }, setup).plans).toEqual({ v: "pa da pb db" });
    expect(check({ plans: { v: "pc dc" }, assignments: { b: "v" } }, setup).plans).toEqual({
      v: "pc dc pb db",
    });
    // Asking again for what is already so changes nothing.
    expect(check({ assignments: { a: "v" } }, setup).plans).toEqual({ v: "pa da" });
  });

  it.each([
    ["missing_pickup", "da pb db"],
    ["missing_dropoff", "pa pb db"],
    ["dropoff_before_pickup", "da pa pb db"],
    ["duplicate_stop", "pa pa da pb db"],
  ])("takes out one job with a %s and keeps the rest", (code, plan) => {
    expect(check({ plans: { v: plan } })).toMatchObject({
      plans: { v: "pb db" },
      rejected: { a: code },
    });
  });

  it("never lets a vehicle be overloaded", () => {
    const result = check(
      { plans: { v: "pa pb pc da db dc" } },
      { jobs: { a: { demand: 1 }, b: { demand: 1 }, c: { demand: 1 } } }
    );
    expect(result).toMatchObject({ plans: { v: "pa pb da db" }, rejected: { c: "over_capacity" } });
    expect(result.reasons[0]).toBe(
      "Unit v would carry more than its capacity of 2 after this pickup (the job needs 1)"
    );
  });

  it("counts what is on board", () => {
    const setup = {
      jobs: { a: { ...onBoardV, demand: 2 } },
      vehicles: { v: { stops: "da" } },
      doneBefore: "pa",
    };
    expect(check({ plans: { v: "pb da db" } }, setup)).toMatchObject({
      plans: { v: "da" },
      rejected: { b: "over_capacity" },
    });
    expect(check({ plans: { v: "da pb db" } }, setup).plans).toEqual({ v: "da pb db" });
  });

  it("refuses unknown and unavailable vehicles, and unknown and finished jobs", () => {
    expect(
      check(
        { plans: { ghost: "pa da", w: "pb db", v: "px dx pc dc" } },
        {
          vehicles: { w: { available: false } },
          jobs: { c: { status: "cancelled" } },
          doneBefore: "pc dc",
        }
      )
    ).toMatchObject({
      plans: { v: "" },
      rejected: {
        a: "unknown_vehicle",
        b: "vehicle_unavailable",
        x: "unknown_job",
        c: "job_closed",
      },
    });
  });

  it("gives a job to one vehicle only", () => {
    expect(check({ plans: { v: "pa da", w: "pa da pb db" } })).toMatchObject({
      plans: { v: "pa da", w: "pb db" },
      rejected: { a: "assigned_twice" },
    });
  });

  it("keeps a vehicle's plan when the new one forgets the load on board", () => {
    const setup = {
      jobs: { a: onBoardV },
      vehicles: { v: { stops: "da" } },
      doneBefore: "pa",
    };
    const result = check({ plans: { v: "pb db" } }, setup);
    expect(result).toMatchObject({
      plans: {},
      rejected: { a: "incomplete_plan", b: "incomplete_plan" },
    });
    expect(result.reasons[1]).toBe("the plan for Unit v leaves out A, which is on board");
  });

  it("does not move what is on board, or what somebody else assigned", () => {
    const setup = {
      jobs: {
        a: onBoardV,
        b: { strategy: "manual", status: "en_route", vehicleId: "v" } as const,
      },
      vehicles: { v: { stops: "da pb db" } },
      doneBefore: "pa",
    };
    expect(check({ plans: { w: "da pb db pc dc" } }, setup)).toMatchObject({
      plans: { w: "pc dc" },
      rejected: { a: "already_picked_up", b: "not_assignable" },
    });
    expect(check({ plans: { v: "pa da pb db" } }, setup).rejected).toMatchObject({
      a: "already_picked_up",
    });
    // On its own vehicle it can be reordered, not dropped.
    expect(check({ plans: { v: "pb da db" } }, setup).plans).toEqual({ v: "pb da db" });
    expect(check({ plans: { v: "da" } }, setup).rejected).toEqual({ b: "incomplete_plan" });
  });

  it("forgives stops that were served while the dispatcher was thinking", () => {
    const setup = {
      jobs: { a: onBoardV, c: { status: "complete", vehicleId: "v" } as const },
      vehicles: { v: { stops: "da" } },
    };
    expect(check({ plans: { v: "dc pa pb da db" } }, setup)).toMatchObject({
      plans: { v: "pb da db" },
      rejected: {},
    });
  });
});

// ─── Asking over HTTP ───────────────────────────────────────────────

describe("ExternalDispatcher", () => {
  let server: http.Server | null = null;
  const snapshot: DispatchSnapshot = {
    version: 1,
    requestId: "round-1",
    time: "2024-01-01T07:00:00.000Z",
    timeMs: 0,
    detourFactor: 1.3,
    jobs: [],
    vehicles: [],
  };

  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  async function listen(handler: http.RequestListener): Promise<string> {
    server = http.createServer(handler);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const ask = (url: string, over: { token?: string; timeoutMs?: number } = {}) =>
    new ExternalDispatcher({ url, timeoutMs: 2000, ...over }).ask(snapshot);

  it("posts the snapshot with the token and reads the answer", async () => {
    let seen: { method?: string; auth?: string; body: string } | null = null;
    const url = await listen(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      seen = { method: req.method, auth: req.headers.authorization, body };
      res.end(JSON.stringify({ version: 1, assignments: [{ jobId: "a", vehicleId: "v" }] }));
    });
    expect(await ask(url, { token: "s3cret" })).toEqual({
      version: 1,
      plans: [],
      assignments: [{ jobId: "a", vehicleId: "v" }],
      unassigned: [],
    });
    expect(seen).toMatchObject({ method: "POST", auth: "Bearer s3cret" });
    expect(JSON.parse(seen!.body)).toEqual(snapshot);
  });

  it("refuses a redirect without following it", async () => {
    let asked = 0;
    const url = await listen((_req, res) => {
      asked++;
      res.writeHead(307, { location: "http://127.0.0.1:1/elsewhere" }).end();
    });
    await expect(ask(url)).rejects.toMatchObject({ kind: "redirect" });
    expect(asked).toBe(1);
  });

  it.each([
    ["http_error", (_req, res) => res.writeHead(503).end("busy")],
    ["invalid_answer", (_req, res) => res.end("<html>")],
    ["invalid_answer", (_req, res) => res.end('{"version":2}')],
    ["invalid_answer", (_req, res) => res.end(Buffer.alloc(9 * 1024 * 1024, 32))],
    [
      "invalid_answer",
      (_req, res) =>
        res.end(
          '{"version":1,"plans":[{"vehicleId":"v","stops":[]},{"vehicleId":"v","stops":[]}]}'
        ),
    ],
    ["timeout", () => undefined],
    // Headers in time, body never complete.
    ["timeout", (_req, res) => void res.write("{")],
    ["unreachable", (req) => void req.socket.destroy()],
  ] satisfies [string, http.RequestListener][])("reports %s", async (kind, handler) => {
    const url = await listen(handler);
    const error = await ask(`${url}/hook?key=s3cret`, { token: "t0ken", timeoutMs: 300 }).catch(
      (e) => e
    );
    expect(error).toMatchObject({ kind });
    expect(`${error.message} ${error.stack}`).not.toMatch(/s3cret|t0ken|127\.0\.0\.1/);
  });
});
