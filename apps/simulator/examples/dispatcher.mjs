#!/usr/bin/env node
/**
 * An example dispatcher for Moveet, with no dependencies:
 *
 *   node examples/dispatcher.mjs --port 8080
 *   npm run benchmark -- delivery-day --dispatch-url http://127.0.0.1:8080
 *
 * Moveet posts what it knows, this answers who does what. Replace `decide` with
 * your own algorithm. It has to depend on the request alone: with a clock or a
 * random number in it, two runs of the same seed no longer give the same report.
 */
import http from "node:http";
import { pathToFileURL } from "node:url";

/** Seconds of extra driving one second of lateness is worth. */
const LATE_COST = 10;

/**
 * Goes through the waiting jobs, most urgent first, and puts each one where it
 * delays its vehicle's round the least.
 */
export function decide({ version, timeMs, jobs, vehicles, detourFactor = 1.3 }) {
  const cost = (vehicle, stops) => planCost(vehicle, stops, byId, timeMs, detourFactor);
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const plans = new Map(vehicles.filter((v) => v.available).map((v) => [v, v.stops]));
  const changed = new Set();
  const unassigned = [];

  const waiting = jobs
    .filter((job) => job.assignable && !job.vehicleId)
    .sort((a, b) => a.deadline - b.deadline || a.createdAt - b.createdAt);
  for (const job of waiting) {
    let best = null;
    for (const [vehicle, stops] of plans) {
      const before = cost(vehicle, stops);
      for (let i = 0; i <= stops.length; i++) {
        for (let j = i; j <= stops.length; j++) {
          const plan = [
            ...stops.slice(0, i),
            { jobId: job.id, kind: "pickup" },
            ...stops.slice(i, j),
            { jobId: job.id, kind: "dropoff" },
            ...stops.slice(j),
          ];
          const added = cost(vehicle, plan) - before;
          if (Number.isFinite(added) && (!best || added < best.added)) {
            best = { vehicle, plan, added };
          }
        }
      }
    }
    if (best) {
      plans.set(best.vehicle, best.plan);
      changed.add(best.vehicle);
    } else {
      unassigned.push({ jobId: job.id, reason: "no vehicle has room for it" });
    }
  }

  return {
    version,
    plans: [...changed].map((vehicle) => ({ vehicleId: vehicle.id, stops: plans.get(vehicle) })),
    unassigned,
  };
}

/**
 * Seconds until the round is done and until each customer has their delivery,
 * plus a penalty for being late. Infinite when the vehicle would be overloaded.
 */
function planCost(vehicle, stops, jobs, now, detour) {
  let time = Math.max(now, vehicle.busyUntil ?? 0);
  let { position, load } = vehicle;
  let late = 0;
  let waiting = 0;
  for (const { jobId, kind } of stops) {
    const job = jobs.get(jobId);
    const stop = job[kind];
    load += kind === "pickup" ? job.demand : -job.demand;
    if (load > vehicle.capacity) return Number.POSITIVE_INFINITY;
    const km = distanceKm(position, stop.position) * detour;
    time += (km / vehicle.speedKmh) * 3_600_000;
    late += Math.max(0, time - (stop.window?.end ?? Number.POSITIVE_INFINITY));
    if (kind === "dropoff") {
      late += Math.max(0, time - job.deadline);
      waiting += time - now;
    }
    time = Math.max(time, stop.window?.start ?? 0) + stop.serviceSeconds * 1000;
    position = stop.position;
  }
  return (time - now + waiting + late * LATE_COST) / 1000;
}

/** Straight-line distance. */
function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * rad);
  return Math.hypot(x, b.lat - a.lat) * rad * 6371;
}

/** The HTTP side: one POST with JSON in and JSON out. */
export function createDispatcher({ token } = {}) {
  return http.createServer(async (req, res) => {
    const reply = (status, body) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.method !== "POST") return reply(405, { error: "POST a dispatch request" });
    if (token && req.headers.authorization !== `Bearer ${token}`) {
      return reply(401, { error: "wrong or missing token" });
    }
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      if (request.version !== 1) return reply(400, { error: "unknown protocol version" });
      return reply(200, decide(request));
    } catch (error) {
      return reply(400, { error: String(error) });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf("--port");
  const port = at === -1 ? 8080 : Number(process.argv[at + 1]);
  // DISPATCHER_TOKEN is what Moveet sends when EXTERNAL_DISPATCH_TOKEN is set.
  const server = createDispatcher({ token: process.env.DISPATCHER_TOKEN });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Dispatcher listening on http://127.0.0.1:${server.address().port}`);
  });
}
