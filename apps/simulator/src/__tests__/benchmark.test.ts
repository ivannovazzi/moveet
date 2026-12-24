import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { main, parseBenchmarkArgs } from "../headless/benchmark-cli";
import type { BenchmarkReport } from "../headless/benchmark";
import { EXIT_ASSERTION_FAILURE, EXIT_PASS, EXIT_USAGE } from "../headless/scenario-cli";
import type { DispatchSnapshot } from "../modules/dispatch";
import { scenarioSchema } from "../modules/scenario/types";

vi.mock("../utils/logger", () => {
  const quiet = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  return { default: quiet, createLogger: () => quiet };
});

const ROOT = path.join(__dirname, "..", "..");
const EXAMPLE = path.join(ROOT, "examples", "dispatcher.mjs");
/** Long enough for the first rush to be under way. */
const SHORT = ["--max-seconds", "900", "--network", "bundled"];

interface Example {
  decide(snapshot: DispatchSnapshot): unknown;
  createDispatcher(options?: { token?: string }): http.Server;
}

let example: Example;
const servers: http.Server[] = [];

async function serve(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function benchmark(...args: string[]) {
  const lines: string[] = [];
  const code = await main(args, (line) => lines.push(line));
  return { code, text: lines.join("\n") };
}

beforeAll(async () => {
  example = (await import(pathToFileURL(EXAMPLE).href)) as Example;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

afterAll(() => vi.restoreAllMocks());

describe("benchmark", () => {
  it("compares every strategy on the bundled scenario, the external one included", async () => {
    const url = await serve(example.createDispatcher());
    const reportPath = path.join(os.tmpdir(), `benchmark-${process.pid}.json`);
    const { code, text } = await benchmark(
      ...["delivery-day", ...SHORT, "--dispatch-url", url, "--report", reportPath]
    );
    const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as BenchmarkReport;
    fs.rmSync(reportPath);

    expect(code).toBe(EXIT_PASS);
    expect(report).toMatchObject({
      version: 1,
      scenario: "Delivery Day",
      map: "bundled demo map",
      seed: 1,
      vehicles: 8,
      simSeconds: 900,
      idleVehicles: "hold",
    });
    expect(report.results.map((r) => r.strategy)).toEqual([
      "nearest",
      "best_eta",
      "insertion",
      "external",
    ]);
    const [first] = report.results;
    for (const result of report.results) {
      expect(result.jobs.total).toBe(first.jobs.total);
      expect(result.distanceKm).toBeGreaterThan(result.emptyKm);
      expect(result.utilisation).toBeGreaterThan(0);
      expect(result.utilisation).toBeLessThanOrEqual(1);
      expect(result.problems).toEqual([]);
    }
    const external = report.results[3];
    expect(external.external).toMatchObject({ failures: {}, rejections: {}, fallbackJobs: 0 });
    expect(external.external!.rounds).toBeGreaterThan(0);
    expect(report.timing[3].dispatchLatencyMs?.requests).toBe(external.external!.rounds);
    expect(report.timing[0].dispatchLatencyMs).toBeNull();
    expect(text).toMatch(/^Strategy +Jobs done +Late +Wait mean .*Empty +Utilisation +Dispatch/m);
    expect(text).toMatch(/^external +\d+\/\d+ .* \d+\.\d ms$/m);
    // Where the dispatcher runs is nobody's business but the operator's.
    expect(text + JSON.stringify(report)).not.toContain(url);
  }, 120_000);

  it("gives the same results however long the dispatcher takes", async () => {
    let calls = 0;
    const slow = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const answer = JSON.stringify(example.decide(JSON.parse(body)));
      setTimeout(() => res.end(answer), calls++ % 3 === 0 ? 40 : 0);
    });
    const args = ["delivery-day", ...SHORT, "--strategies", "external", "--json"];
    const quick = await benchmark(
      ...args,
      "--dispatch-url",
      await serve(example.createDispatcher())
    );
    const delayed = await benchmark(...args, "--dispatch-url", await serve(slow));
    expect(calls).toBeGreaterThan(3);
    const results = ({ text }: { text: string }) =>
      JSON.stringify((JSON.parse(text) as BenchmarkReport).results);
    expect(results(delayed)).toBe(results(quick));
  }, 120_000);

  it("says when the fallback did the external dispatcher's work, and exits 1", async () => {
    const url = await serve(http.createServer((_req, res) => res.writeHead(500).end()));
    const args = ["delivery-day", ...SHORT, "--strategies", "external,insertion"];
    const { code, text } = await benchmark(
      ...[...args, "--dispatch-url", url, "--fallback", "insertion", "--json"]
    );
    expect(code).toBe(EXIT_ASSERTION_FAILURE);
    const [external, insertion] = (JSON.parse(text) as BenchmarkReport).results;
    expect(external.external!.failures.http_error).toBe(external.external!.rounds);
    expect(external.external!.fallbackJobs).toBeGreaterThan(0);
    expect(external.problems[0]).toMatch(/not all of this is the external dispatcher's work/);
    expect(insertion.problems).toEqual([]);
  }, 120_000);

  /** A dispatcher that gives every waiting job to the first vehicle, as `stops` says. */
  const planning = (stops: (jobId: string) => object[]) =>
    http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      const { jobs, vehicles } = JSON.parse(body) as DispatchSnapshot;
      const waiting = jobs.filter((job) => job.assignable && !job.vehicleId);
      const plan = { vehicleId: vehicles[0].id, stops: waiting.flatMap(({ id }) => stops(id)) };
      res.end(JSON.stringify({ version: 1, plans: waiting.length > 0 ? [plan] : [] }));
    });

  it("exits 1 when refused plans left jobs undone without a fallback", async () => {
    const url = await serve(planning((jobId) => [{ jobId, kind: "pickup" }]));
    const args = ["delivery-day", ...SHORT, "--strategies", "external,insertion"];
    const { code, text } = await benchmark(
      ...[...args, "--dispatch-url", url, "--fallback", "none", "--json"]
    );
    expect(code).toBe(EXIT_ASSERTION_FAILURE);
    const [external, insertion] = (JSON.parse(text) as BenchmarkReport).results;
    expect(external.jobs.done).toBe(0);
    expect(external.problems).toHaveLength(1);
    expect(external.problems[0]).toMatch(
      /^\d+ jobs left undone because the external dispatcher's plans for them were refused: .*missing_dropoff/
    );
    // Out of time is not a problem of the strategy.
    expect(insertion.jobs.unfinished).toBeGreaterThan(0);
    expect(insertion.problems).toEqual([]);
  }, 120_000);

  it("takes a dispatcher that leaves jobs waiting at its word", async () => {
    const url = await serve(planning(() => []));
    const { code, text } = await benchmark(
      ...["delivery-day", ...SHORT, "--strategies", "external", "--dispatch-url", url, "--json"],
      ...["--fallback", "none"]
    );
    expect(code).toBe(EXIT_PASS);
    expect((JSON.parse(text) as BenchmarkReport).results[0].problems).toEqual([]);
  }, 120_000);

  it("explains what cannot be run and exits 2", async () => {
    const usage = async (...args: string[]) => {
      const { code, text } = await benchmark(...args);
      expect(code).toBe(EXIT_USAGE);
      return text;
    };
    expect(await usage()).toContain("Usage: moveet benchmark");
    expect(await usage("a", "b")).toContain("Expected one scenario");
    expect(await usage("a", "--nope")).toContain("Unknown option: --nope");
    expect(await usage("a", "--strategies", "nearest,luck")).toContain("must be one of");
    expect(await usage("a", "--seed", "x")).toContain("--seed must be a whole number");
    expect(await usage("a", "--seed")).toContain("--seed requires a value");
    expect(await usage("a", "--fallback", "external")).toContain("--fallback must be one of");
    expect(await usage("a", "--dispatch-timeout-ms", "0")).toContain("--dispatch-timeout-ms");
    expect(await usage("no-such-scenario")).toContain("Scenario not found");
    expect(await usage("delivery-day", "--strategies", "external")).toContain("--dispatch-url");
    const credentials = await usage("a", "--dispatch-url", "http://me:s3cret@host");
    expect(credentials).toContain("must not contain credentials");
    expect(credentials).not.toContain("s3cret");
    expect((await benchmark("--help")).code).toBe(EXIT_PASS);
  });

  it("reads its options", () => {
    expect(
      parseBenchmarkArgs([
        ...["day.json", "--strategies", "insertion,nearest,insertion", "--idle", "roam"],
        ...["--vehicles", "5", "--seed", "0", "--step-ms", "500", "--dispatch-timeout-ms", "50"],
      ])
    ).toEqual({
      file: "day.json",
      strategies: ["insertion", "nearest"],
      idle: "roam",
      vehicles: 5,
      seed: 0,
      stepMs: 500,
      dispatchTimeoutMs: 50,
    });
  });
});

describe("the bundled delivery-day scenario", () => {
  const file = path.join(ROOT, "data", "scenarios", "delivery-day.json");
  const scenario = scenarioSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));

  it("leaves the strategy open and stays inside the bundled map", () => {
    const jobs = scenario.events.flatMap(({ action }) =>
      action.type === "create_job" ? [action] : []
    );
    expect(jobs).toHaveLength(48);
    for (const { strategy, pickup, dropoff } of jobs) {
      expect(strategy).toBeUndefined();
      for (const { lat, lng } of [pickup, dropoff]) {
        expect(lat).toBeGreaterThan(-1.295);
        expect(lat).toBeLessThan(-1.275);
        expect(lng).toBeGreaterThan(36.805);
        expect(lng).toBeLessThan(36.835);
      }
    }
  });

  // Without late jobs to avoid, every strategy looks the same.
  it("cannot be served on time by sending the nearest van", async () => {
    const { code, text } = await benchmark(
      ...["delivery-day", "--network", "bundled", "--strategies", "nearest", "--json"]
    );
    expect(code).toBe(EXIT_PASS);
    const [{ jobs }] = (JSON.parse(text) as BenchmarkReport).results;
    expect(jobs).toMatchObject({ total: 48, done: 48 });
    expect(jobs.late).toBeGreaterThanOrEqual(5);
    expect(jobs.late).toBeLessThanOrEqual(24);
  }, 120_000);
});

describe("the example dispatcher", () => {
  const at = (km: number) => ({ lat: 0, lng: km / 111.19 });
  const job = (id: string, from: number, to: number, more: object = {}) => ({
    id,
    reference: id,
    status: "pending" as const,
    demand: 1,
    assignable: true,
    createdAt: 0,
    deadline: 3_600_000,
    pickup: { position: at(from), serviceSeconds: 0, done: false },
    dropoff: { position: at(to), serviceSeconds: 0, done: false },
    ...more,
  });
  const van = (id: string, km: number, more: object = {}) => ({
    ...{ id, name: id, type: "car", position: at(km), speedKmh: 40, capacity: 2, load: 0 },
    ...{ available: true, stops: [], ...more },
  });
  const decide = (jobs: object[], vehicles: object[], more: object = {}) =>
    example.decide({
      ...{ version: 1, requestId: "round-1", time: "1970-01-01T00:00:00.000Z", timeMs: 0 },
      jobs,
      vehicles,
      ...more,
    } as DispatchSnapshot) as {
      plans: Array<{ vehicleId: string; stops: Array<{ jobId: string; kind: string }> }>;
      unassigned: unknown[];
    };

  it("gives a job to the van that is closest to it", () => {
    const { plans } = decide([job("a", 9, 12)], [van("far", 0), van("near", 10)]);
    expect(plans.map((p) => p.vehicleId)).toEqual(["near"]);
  });

  it("does not overload a van, and says what it left behind", () => {
    const { plans, unassigned } = decide(
      [job("a", 1, 9, { demand: 2 }), job("b", 2, 8), job("c", 1, 2, { demand: 3 })],
      [van("v", 0)]
    );
    const order = plans[0].stops.map((s) => `${s.kind} ${s.jobId}`);
    expect(order).toHaveLength(4);
    const [pickA, dropA, pickB, dropB] = ["pickup a", "dropoff a", "pickup b", "dropoff b"].map(
      (stop) => order.indexOf(stop)
    );
    expect(dropA < pickB || dropB < pickA).toBe(true);
    expect(unassigned).toEqual([{ jobId: "c", reason: "no vehicle has room for it" }]);
  });

  it("reckons with the detours it is told about", () => {
    const [near, far] = [job("near", -0.5, -0.55), job("far", 1, 1.1)];
    far.pickup = { ...far.pickup, window: { end: 300_000 } } as typeof far.pickup;
    const first = (detourFactor?: number) => {
      const { plans } = decide([near, far], [van("v", 0)], { detourFactor });
      return plans[0].stops[0].jobId;
    };
    expect(first()).toBe("near");
    expect(first(2)).toBe("far");
  });

  it("runs on its own and checks its token", async () => {
    const child = spawn(process.execPath, [EXAMPLE, "--port", "0"], {
      env: { ...process.env, DISPATCHER_TOKEN: "s3cret" },
    });
    try {
      const url = await new Promise<string>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`exited with ${code}`)));
        child.stdout.once("data", (line) => resolve(/http:\S+/.exec(String(line))![0]));
      });
      const post = (body: string, token = "s3cret") =>
        fetch(url, { method: "POST", body, headers: { authorization: `Bearer ${token}` } });
      const empty = JSON.stringify({ version: 1, timeMs: 0, jobs: [], vehicles: [] });
      expect(await (await post(empty)).json()).toEqual({ version: 1, plans: [], unassigned: [] });
      expect((await post(empty, "wrong")).status).toBe(401);
      expect((await post('{"version":2}')).status).toBe(400);
      expect((await post("{")).status).toBe(400);
      expect((await fetch(url)).status).toBe(405);
    } finally {
      child.kill();
    }
  });
});
