# Writing a dispatcher

Moveet sends a `POST` with JSON and waits for the answer; simulated time stands still meanwhile. It asks when a job arrives, when a vehicle becomes free while jobs wait, and at regular intervals while a job could still be moved.

Request (times are simulated, in epoch milliseconds):

```json
{
  "version": 1, "requestId": "round-7", "timeMs": 1704092700000, "detourFactor": 1.74,
  "jobs": [{
    "id": "a", "status": "pending", "demand": 2, "assignable": true, "createdAt": 1704092700000, "deadline": 1704095400000,
    "pickup": { "position": { "lat": -1.2842, "lng": 36.8215 }, "window": { "end": 1704093600000 }, "serviceSeconds": 60, "done": false },
    "dropoff": { "position": { "lat": -1.2854, "lng": 36.8326 }, "serviceSeconds": 0, "done": false }
  }],
  "vehicles": [{
    "id": "scenario-0", "type": "car", "position": { "lat": -1.2801, "lng": 36.819 }, "speedKmh": 17.2,
    "capacity": 6, "load": 0, "available": true, "stops": [{ "jobId": "b", "kind": "dropoff" }]
  }]
}
```

To estimate a drive in hours, take the straight line in km, times `detourFactor` (how much longer the roads have been so far), divided by the vehicle's `speedKmh`.

Answer, with either or both of these (`unassigned` with a `jobId` and a `reason` is optional):

```json
{
  "version": 1,
  "assignments": [{ "jobId": "a", "vehicleId": "scenario-0" }],
  "plans": [{ "vehicleId": "scenario-1", "stops": [{ "jobId": "c", "kind": "pickup" }, { "jobId": "c", "kind": "dropoff" }] }]
}
```

`assignments` puts the job after everything the vehicle already has. A plan is the vehicle's complete new list of stops, so it must keep what is on board. Use only jobs with `assignable` and vehicles with `available`. A job that already has a `vehicleId` is assigned, and naming it again moves it.

A complete dispatcher, first job first, to the van with the fewest stops:

```js
import http from "node:http";

function decide({ version, jobs, vehicles }) {
  const vans = vehicles.filter((v) => v.available).map((v) => ({ id: v.id, capacity: v.capacity, stops: v.stops.length }));
  const assignments = [];
  for (const job of jobs.filter((j) => j.assignable && !j.vehicleId)) {
    const van = vans.filter((v) => v.capacity >= job.demand).sort((a, b) => a.stops - b.stops)[0];
    if (!van) continue; // left out: Moveet asks again
    assignments.push({ jobId: job.id, vehicleId: van.id });
    van.stops += 2;
  }
  return { version, assignments };
}

http.createServer(async (req, res) => {
  if (req.method !== "POST") return res.writeHead(405).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(decide(JSON.parse(body))));
}).listen(8080, "127.0.0.1");
```

Save it as `dispatcher.mjs`, start it with `node dispatcher.mjs`, then:

```bash
moveet benchmark delivery-day --strategies insertion,external --dispatch-url http://127.0.0.1:8080
```

A richer one that combines trips is `apps/simulator/examples/dispatcher.mjs` in the checkout.

- Decide from the request alone. With a clock or a random number the same seed stops giving the same result.
- If it wants a token, put it in `EXTERNAL_DISPATCH_TOKEN`; it arrives as `Authorization: Bearer ...`.
- When it is unreachable, slower than `--dispatch-timeout-ms` (10000) or answers something invalid, `--fallback` (default `nearest`) assigns the jobs and the benchmark exits 1. `--fallback none` leaves them waiting instead, and the benchmark exits 1 as well. It also exits 1 when refused plans left jobs undone.
- To see what was refused and why, read the benchmark's warning, or `dispatch.external` in the report of `moveet run <scenario> --strategy external --dispatch-url ... --report out.json`. Codes such as `over_capacity`, `missing_dropoff` and `incomplete_plan` say what is wrong with the plan.
