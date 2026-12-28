# Moveet Simulator

Vehicle location simulator for fleet management systems. Simulates multiple vehicles moving along real road networks using OpenStreetMap data with features like heat zones, pathfinding, and external adapter integration.

## Features

- **Real Road Networks**: builds a bidirectional graph from OpenStreetMap GeoJSON for realistic movement
- **Pathfinding**: cheapest routes from a contraction hierarchy (or A\*), off-loaded to a worker-thread pool; turn restrictions, one-ways, surface/smoothness and congestion costs
- **Multi-stop Routing**: waypoints with per-stop dwell times
- **Traffic & Heat Zones**: time-of-day congestion model and dynamic slowdown polygons
- **Realistic Traffic**: vehicles stop at traffic signals and signs, queue, and follow each other across junctions. See [Traffic model](#traffic-model)
- **Incidents**: accidents/closures/construction that re-cost the network and trigger reroutes
- **Geofences**: enter/exit detection along the way driven, with events
- **Fleets**: fleet definitions and vehicle assignment
- **Jobs**: pickup/dropoff work orders with vehicle assignment (nearest / best-ETA / manual), a full status lifecycle driven by the vehicle's own routing events, per-leg ETAs priced like the planned route (road speeds, turns, signals, and the service time at the stops before), and SLA-breach tracking
- **Device Fault Injection**: per-vehicle device faults — frozen GPS, clock skew/drift, duplicate and out-of-order messages, battery death, teleport/spoofing, correlated GPS drift, uplink loss with store-and-forward, per-device reporting cadence — reproducible under a fixed seed and configurable at runtime
- **Conditions**: named, time-bounded situations applied to vehicles, fleets, vehicle types or a seeded share of the fleet. Several stack on one vehicle (weak signal, drift, low battery and parked at once), from boot config, REST or a scenario
- **Start Points and Parking**: spawn vehicles at given coordinates (per vehicle id, per type or for all, with spread, heading and a first destination), relocate them at runtime, and park them with stationary GPS wander
- **Recording & Replay**: capture a live run to NDJSON and replay it
- **Headless Generation**: deterministic fast-forward generation of recordings
- **Analytics**: per-tick fleet/vehicle stats, broadcast and persisted as a time-series
- **Persistence**: optional SQLite state snapshots + restore
- **Real-time Transport**: WebSocket broadcasting behind a transport seam (`WS_TRANSPORT`): in-process by default, or Redis pub/sub fan-out to a standalone gateway process; optional external adapter integration
- **Observability**: Prometheus `/metrics` endpoint (`prom-client`) and continuous correlation IDs propagated to the adapter as `x-request-id`
- **Docker Support**

## Requirements

- Node.js 26 (the repo pins Node 26; the `better-sqlite3` native module is compiled for your Node major on install)
- Docker (optional)
- OpenStreetMap export file (.geojson)

## Installation

```bash
git clone https://github.com/ivannovazzi/moveet.git
cd moveet/apps/simulator
npm install
```

## Environment Setup

Copy the example environment file:

```bash
cp .env.example .env
```

Edit `.env` with your configuration. Nothing is required: road networks live in the map library under `MAPS_DIR` (default `./data/maps`), one directory per map:

```
data/maps/
  state.json              # { "activeId": "<id>" }, survives restarts
  <id>/network.geojson    # road network from apps/network
  <id>/land.geojson       # optional water, parks and land use
  <id>/buildings/         # optional 3D building tiles
  <id>/meta.json          # id, label, bbox, source, sizes, counts, createdAt
```

On first start with an empty library, an existing `./data/network.geojson` (plus `./data/land.geojson` and `./data/buildings/`) is imported as the map `imported`; with nothing to import, the bundled default map (`assets/default-map/`, a compact Nairobi CBD network built with the pipeline below; OpenStreetMap data, ODbL) is used so the server always boots. A directory dropped into the library by hand gets its `meta.json` written on first listing.

### Building maps at runtime

`POST /maps` builds a new map from OpenStreetMap data and adds it to the library: the Geofabrik extract is downloaded, cut to the bbox, filtered to driveable roads, exported, pruned, validated, given its road heights and its water, parks and land use, and (unless `buildings: false`) tiled into 3D buildings. The body is `{ "preset": "<name>" }` (see `GET /maps/presets`) or `{ "label", "bbox": [w, s, e, n], "geofabrik": "<extract path>" }`, plus `buildings` (default true) and `activate` (default false). It answers 202 with the job.

- The work runs in a child process (the `apps/network` pipeline, bundled into `dist/workers/map-build-child.mjs`), so the simulator stays responsive. It needs `osmium` on the PATH; the Docker image ships it.
- `POST /maps/:id/land` adds water, parks and land use to a map that was built without them, cut from the extract and area in its `meta.json`. It goes through the same queue (`kind: "land"`) and changes nothing else of the map, so it can run while the map is in use. An imported map does not record its source and is refused with 422; use the `land` command of `apps/network` for it. A bundled demo map from an earlier version gets the shipped file at startup.
- Road heights come from the Copernicus GLO-30 elevation model, downloaded from its public bucket on AWS (about 5 MB for a city, cached like the extracts). Vehicles on such a map carry an `altitude` in metres above sea level: in `GET /vehicles`, on the WebSocket, in recordings and in the push to the adapter. If the model cannot be reached the map is built without heights and the job's `warning` says so. Maps from before have none; build them again, or see the `heights` command of [`apps/network`](../network/README.md#road-heights).
- One build runs at a time; up to `MAP_BUILD_MAX_QUEUED` more wait, beyond that 409. `DELETE /maps/jobs/:id` cancels (the process group, osmium included, is killed and partial output removed).
- Progress goes out on the `mapjob` WebSocket channel: `{ id, status: queued|running|done|failed|cancelled, step, progress (0..1), bytesDownloaded?, totalBytes?, error?, warning?, mapId? }`. `GET /maps/jobs[/:id]` returns the same objects.
- `GET /maps/geofabrik?bbox=w,s,e,n` lists the Geofabrik extracts whose boundary contains a bbox, smallest first. Geofabrik's official index is cached in the cache dir and is the allowlist: `POST /maps` rejects any extract path it does not list, and never takes a URL. A region goes by its path without the directory Geofabrik keeps its files in: `africa/kenya`, though `africa/kenya/kenya` is understood too.
- `GET /maps/geocode?q=` searches places through Nominatim (`NOMINATIM_URL`) with a project User-Agent, at most one request per second, results cached.
- Guards: `ALLOW_MAP_BUILDS=false` turns builds off (403); bboxes must be ordered and at most `MAP_BUILD_MAX_AREA_KM2`; builds are refused (507) once the maps use `MAP_BUILD_DISK_QUOTA_MB`. `GET /maps` reports `buildsAllowed` and `buildLimits`.
- Downloads are cached in `MAP_BUILD_CACHE_DIR` (default `<MAPS_DIR>/.cache`, so on the same volume) and revalidated by ETag, so a second build in the same region skips the download. The cache does not count against the quota; clear it by hand when it grows.

## Configuration Options

All config is parsed and validated through a single zod schema in `src/utils/config.ts`. Invalid values fail fast at startup with a descriptive error.

| Variable                      | Description                                                                              | Default                |
| ----------------------------- | ---------------------------------------------------------------------------------------- | ---------------------- |
| `PORT`                        | HTTP server port                                                                         | 5010                   |
| `HOST`                        | Interface the servers bind to; `0.0.0.0` exposes them to the network                      | 127.0.0.1              |
| `CORS_ORIGINS`                | Browser origins allowed to call the API and open WebSockets (comma list, or `*`)         | local UI and API docs  |
| `API_TOKEN`                   | Token required on REST and WebSocket; empty = off. See [Access control](#access-control) | (empty)                |
| `MAPS_DIR`                    | Map library root (maps + persisted active map); which map runs is chosen at runtime      | ./data/maps            |
| `ALLOW_MAP_BUILDS`            | Allow `POST /maps` builds (Geofabrik + osmium); false answers 403                        | true                   |
| `MAP_BUILD_MAX_AREA_KM2`      | Largest build bbox, km²                                                                  | 2500                   |
| `MAP_BUILD_DISK_QUOTA_MB`     | Disk budget for library maps; builds refused (507) once reached (cache not counted)      | 4096                   |
| `MAP_BUILD_MAX_QUEUED`        | Builds that may wait behind the running one (409 beyond)                                 | 3                      |
| `MAP_BUILD_CACHE_DIR`         | Geofabrik download + index cache                                                         | `<MAPS_DIR>/.cache`    |
| `GEOFABRIK_INDEX_TTL_HOURS`   | How long the cached Geofabrik index (build allowlist) is trusted                         | 24                     |
| `NOMINATIM_URL`               | Nominatim instance for `GET /maps/geocode`                                               | nominatim.openstreetmap.org |
| `UPDATE_INTERVAL`             | Vehicle position update frequency (ms)                                                   | 500                    |
| `MIN_SPEED`                   | Minimum vehicle speed (km/h)                                                             | 20                     |
| `MAX_SPEED`                   | Maximum vehicle speed (km/h); must be greater than `MIN_SPEED`                           | 60                     |
| `ACCELERATION`                | Speed increase rate (km/h per tick)                                                      | 5                      |
| `DECELERATION`                | Speed decrease rate (km/h per tick)                                                      | 7                      |
| `TURN_THRESHOLD`              | Angle to trigger turn slowdown (degrees)                                                 | 30                     |
| `SPEED_VARIATION`             | Speed randomization factor (0.0-1.0)                                                     | 0.1                    |
| `HEATZONE_SPEED_FACTOR`       | Speed multiplier inside heat zones (0.0-1.0)                                             | 0.5                    |
| `VEHICLE_COUNT`               | Number of synthetic vehicles when running without an adapter                             | 70                     |
| `VEHICLE_TYPES`               | Optional JSON vehicle-type distribution override (empty = built-in weighting)            | (built-in)             |
| `TRAFFIC_MODEL`               | `realistic` or `simple`. See [Traffic model](#traffic-model)                             | realistic              |
| `DRIVE_SIDE`                  | Side of the road traffic keeps to, `left` or `right`; empty = as in the map's country    | (from the map)         |
| `IDLE_VEHICLES`               | What a vehicle without a job does: `roam` to random places, or `hold` its position       | roam                   |
| `VEHICLE_CAPACITY`            | Job demand a vehicle carries at once, by type, as JSON: `{"car":4,"truck":20}`. See [Jobs and dispatching](#jobs-and-dispatching) | (built-in) |
| `DISPATCH_STRATEGY`           | Strategy of jobs that name none: `nearest`, `best_eta`, `insertion` or `external`          | `external` with a dispatcher URL, else `nearest` |
| `EXTERNAL_DISPATCH_URL`       | Your own dispatcher. See [Bring your own dispatcher](#bring-your-own-dispatcher)         | (empty)                |
| `EXTERNAL_DISPATCH_TOKEN`     | Bearer token sent to it                                                                  | (empty)                |
| `EXTERNAL_DISPATCH_TIMEOUT_MS` | Real milliseconds it has to answer                                                      | 10000                  |
| `EXTERNAL_DISPATCH_FALLBACK`  | Who assigns jobs when it fails: `nearest`, `best_eta`, `insertion`, or `none`            | nearest                |
| `EXTERNAL_DISPATCH_INTERVAL_SECONDS` | Simulated seconds between routine rounds                                          | 30                     |
| `ADAPTER_URL`                 | URL of the external adapter service. **Presence enables the adapter**; empty = disabled  | (empty)                |
| `ADAPTER_API_TOKEN`           | Token sent to the adapter; set it to the adapter's `API_TOKEN`                           | (empty)                |
| `ADAPTER_SYNC_INTERVAL`       | How often (ms) vehicle positions are pushed to the adapter. 0 = follow `UPDATE_INTERVAL` | 0                      |
| `SYNC_ADAPTER_TIMEOUT`        | Timeout (ms) for each adapter sync request                                               | 5000                   |
| `PATHFIND_COOLDOWN_MS`        | Minimum time (ms) between pathfinding retries for an unrouted vehicle; grows up to 64 times on a road cut off from the main part of the map | 3000 |
| `PATHFINDING_KERNEL`          | How the pathfinding workers search: `hierarchy`, `hierarchy-typescript`, `blood` (A*) or `typescript` (A*). See [Pathfinding Kernels](#pathfinding-kernels-pathfinding_kernel) | hierarchy |
| `PATHFINDING_LANDMARKS`       | Reference points that speed up the searches of the A* kernels (0-32); the hierarchy has no use for them. More of them narrow the search but take longer to prepare and more memory; routes stay the same | 8 |
| `PATHFINDING_WORKERS`         | Worker threads that search routes (1-64). They share the roads and the hierarchy; each keeps prices and working memory of its own | 2, or 1 with fewer than four CPU cores (A* kernels: one per core, up to 4) |
| `MAX_SYNC_BACKOFF_MS`         | Maximum backoff delay (ms) between adapter sync attempts after consecutive failures      | 60000                  |
| `SECTORS_N`                   | Size (N x N) of the coarse sector grid for geographically-uniform spawn/POI selection    | 10                     |
| `HEAT_ZONE_REGEN_INTERVAL_MS` | How often (ms) heat zones auto-regenerate                                                | 300000                 |
| `PERSISTENCE_ENABLED`         | Enable the SQLite persistence layer                                                      | false                  |
| `PERSISTENCE_INTERVAL`        | Auto-save snapshot interval (seconds)                                                    | 30                     |
| `RESTORE_STATE`               | Restore state from the latest snapshot on startup                                        | false                  |
| `STATE_DB_PATH`               | Path to the SQLite state database                                                        | data/state.db          |
| `SCENARIO_RUN_HISTORY_LIMIT`  | Finished scenario runs kept in the state database; the oldest are dropped                | 500                    |
| `ANALYTICS_INTERVAL`          | How often (ms) the analytics snapshot is broadcast and persisted                         | 5000                   |
| `LOG_LEVEL`                   | Pino log level (`fatal`/`error`/`warn`/`info`/`debug`/`trace`/`silent`)                  | info                   |
| `WS_TRANSPORT`                | WebSocket fan-out transport: `inprocess` (default) or `redis`                            | inprocess              |
| `REDIS_URL`                   | Redis connection URL; **required when `WS_TRANSPORT=redis`** (and by the gateway)        | (empty)                |
| `WS_PUBSUB_CHANNEL`           | Redis pub/sub channel the simulator publishes to and the gateway subscribes to           | moveet:ws:broadcast    |
| `WS_GATEWAY_PORT`             | Port the standalone WS gateway listens on                                                | 5020                   |
| `FAULTS_ENABLED`              | Enable device-level fault injection                                                      | false                  |
| `FAULT_SEED`                  | Seed for the per-device fault RNG streams; empty = unseeded (`Math.random`)               | (empty)                |
| `FAULT_PROFILES`              | Fault profiles as JSON: `{"default":{...},"vehicles":{"<id>":{...}}}`                     | (empty)                |
| `CONDITIONS`                  | Conditions applied from boot, as a JSON array (same schema as `POST /conditions`)          | (empty)                |
| `START_POINTS`                | Start points as a JSON array (same schema as `PUT /start-points`); empty = random spawn   | (empty)                |

> Note: there is no `USE_ADAPTER` or `SYNC_ADAPTER` flag. The adapter is enabled simply by setting `ADAPTER_URL`.

## Access control

The API can start, stop and reconfigure a run, so it is closed to the network by default:

- **Bind address.** The server and the WebSocket gateway listen on `127.0.0.1`. Set `HOST=0.0.0.0` to accept other machines (the Docker images do, and the compose files publish the ports on `127.0.0.1`).
- **Browser origins.** Only origins in `CORS_ORIGINS` can read responses, send state-changing requests or open a WebSocket; others get `403`. The default is the local UI (`http://localhost:5012`) and this server's own `/api-docs`, on `localhost` and `127.0.0.1`. Set it when the UI runs elsewhere. Clients that send no `Origin` header, such as curl, services and CI jobs, are not affected.
- **API token.** Off by default. With `API_TOKEN` set, every request except `GET /health` needs `Authorization: Bearer <token>` (`401` otherwise), including `/metrics` and `/api-docs`. WebSocket clients send the same header, or `?access_token=<token>` from a browser. Set one whenever `HOST` is not loopback.

```bash
curl -H "Authorization: Bearer $API_TOKEN" localhost:5010/vehicles
```

If the adapter has its own `API_TOKEN`, give it to the simulator as `ADAPTER_API_TOKEN`. In the other direction the adapter reads `SIMULATOR_API_TOKEN`.

## API Endpoints

### Simulation Control

#### `GET /status`

Get current simulation status.

**Response:**

```json
{
  "interval": 500,
  "running": true,
  "ready": true,
  "instanceId": "6f1c1c0e-6a53-4f0e-9d0c-3f1f7b1d2a11",
  "resets": 0,
  "clock": {
    "currentTime": "2026-01-05T07:00:00.000Z",
    "speedMultiplier": 1,
    "hour": 7,
    "timeOfDay": "morning_rush",
    "timeline": 1767596400000,
    "achievedMultiplier": 1
  }
}
```

When no route can be planned, for example because the pathfinding worker was never built,
`routingError` says why. Vehicles then wander without a destination. `GET /health` reports the
same as `subsystems.pathfinding: false`, without the reason, because it is open to everybody.

#### `POST /start`

Start the simulation with optional configuration.

**Request Body:**

```json
{
  "updateInterval": 500,
  "minSpeed": 20,
  "maxSpeed": 60
}
```

#### `POST /stop`

Stop the simulation.

#### `POST /reset`

Reset the simulation to initial state.

### Vehicle Management

#### `GET /vehicles`

Get all vehicles with their current state.

**Response:**

```json
[
  {
    "id": "vehicle-1",
    "name": "Vehicle 1",
    "position": [45.5017, -73.5673],
    "speed": 45,
    "status": "moving"
  }
]
```

#### `POST /direction`

Set destination for specific vehicles.

**Request Body:**

```json
[
  {
    "id": "vehicle-1",
    "lat": 45.5017,
    "lng": -73.5673
  }
]
```

### Network Queries

#### `POST /find-node`

Find the nearest road network node to coordinates.

**Request Body:** `[longitude, latitude]`

#### `POST /find-road`

Find the nearest road to coordinates.

**Request Body:** `[longitude, latitude]`

#### `POST /search`

Search for locations by name.

**Request Body:**

```json
{
  "query": "Main Street"
}
```

#### `GET /network`

Get the entire road network (GeoJSON).

#### `GET /roads`

Get all roads in the network.

#### `GET /pois`

Get all points of interest.

### Map Library

`/network`, `/roads`, `/pois`, `/land` and `/buildings*` always serve the active map.

#### `GET /maps`

`{ maps: MapMeta[], activeId, switching }`.

#### `GET /maps/active`

The active map's meta.

#### `POST /maps/:id/activate`

Hot-swaps the road network. The new graph is built in a worker thread while the current map keeps running and the server keeps answering; then everything tied to the old map is reset: vehicles respawn on the new network, and routes, the route cache, traffic, incidents, jobs, geofences, heat zones and a running scenario are cleared (learned speed profiles are reloaded for the new map). A running simulation resumes. Answers 200 with `{ map, previousId, changed, durationMs, warning? }`, 404 for an unknown map, 409 while another switch is in progress, and 422 when the map cannot be loaded (the previous map stays active). With `ADAPTER_URL` set the switch still happens but `warning` explains that the adapter's fleet now sits on another city. Progress is broadcast as WebSocket `map` frames: `{ status: "switching" | "active" | "error", map, error? }`.

#### `DELETE /maps/:id`

Removes a map from the library; 409 when it is active.

### Heat Zones

#### `POST /heatzones`

Generate new heat zones.

#### `GET /heatzones`

Get current heat zones.

### Configuration

#### `GET /options`

Get current simulation options.

#### `POST /options`

Update simulation options.

### Jobs and dispatching

A job is a pickup and a dropoff. `POST /jobs` and the `create_job` scenario action take the same
fields:

```json
{
  "pickup": { "lat": -1.2842, "lng": 36.8215, "window": { "startSeconds": 300, "endSeconds": 900 }, "serviceSeconds": 60 },
  "dropoff": { "lat": -1.2854, "lng": 36.8326, "window": { "endSeconds": 2400 }, "serviceSeconds": 120 },
  "demand": 2,
  "strategy": "insertion",
  "slaSeconds": 2700
}
```

- `demand` (default 1) is the room the job takes up between pickup and dropoff. A vehicle is never
  given more than its capacity: car 4, truck 20, motorcycle 1, ambulance 1, bus 40, changed per type
  with `VEHICLE_CAPACITY` or per vehicle with `capacity` in `spawn_vehicles`.
- `window` is counted from the moment the job is created. A vehicle that arrives early waits. One
  that arrives late still serves the stop, and the delay is recorded in `lateSeconds`.
- `serviceSeconds` is how long the stop takes: `JOB_PICKUP_DWELL_SECONDS` at the pickup and 0 at the
  dropoff unless given.
- `etaToPickupSeconds` and `etaToDropoffSeconds` on the job run from its assignment to the arrival
  at the stop. They use the driving time the route is priced at, plus the service and the waiting
  for opening hours at the stops before it.
- A stop goes to the nearest road node. If that road is cut off from the main part of the map, the
  stop moves to the nearest node of the main part within 500 m of it. With none that close, the job
  is refused when it is created. The destinations of `POST /direction` and the `dispatch` action
  work the same way.

| Strategy | Who gets the job |
|---|---|
| `nearest` | the closest vehicle without a job |
| `best_eta` | of the closest few without a job, the one with the shortest drive |
| `insertion` | the vehicle whose route, running or not, takes the two stops in at the least cost in driving, lateness and delay for the jobs already on it |
| `external` | whoever your own dispatcher says |
| `manual` | the vehicle named in `vehicleId` |

With `insertion` and `external` a vehicle carries several jobs at once. A new stop goes into its
running route, and it keeps driving the old one until the new one is found. `GET /dispatch` shows
every vehicle's capacity, load and remaining stops.

#### Bring your own dispatcher

Set `EXTERNAL_DISPATCH_URL`, or pass `--dispatch-url` to the scenario and benchmark commands, and
Moveet asks that URL who serves what. Only the operator can set it: no route accepts, shows or
changes it.

[`examples/dispatcher.mjs`](examples/dispatcher.mjs) is a complete dispatcher without dependencies:

```bash
node examples/dispatcher.mjs --port 8080
npm run benchmark -- delivery-day --dispatch-url http://127.0.0.1:8080
```

Moveet sends a `POST` when a job arrives, when a vehicle becomes free while jobs wait, and every
`EXTERNAL_DISPATCH_INTERVAL_SECONDS` as long as a job could still be moved. Requests never overlap.
Every time is simulated, in epoch milliseconds:

```json
{
  "version": 1,
  "requestId": "round-7",
  "time": "2024-01-01T07:05:00.000Z",
  "timeMs": 1704092700000,
  "detourFactor": 1.74,
  "jobs": [
    {
      "id": "...", "reference": "JOB-4F2A", "status": "pending", "demand": 2, "assignable": true,
      "createdAt": 1704092700000, "deadline": 1704095400000,
      "pickup": { "position": { "lat": -1.2842, "lng": 36.8215 }, "window": { "end": 1704093600000 }, "serviceSeconds": 60, "done": false },
      "dropoff": { "position": { "lat": -1.2854, "lng": 36.8326 }, "serviceSeconds": 0, "done": false }
    }
  ],
  "vehicles": [
    {
      "id": "scenario-0", "name": "SV0", "type": "car", "position": { "lat": -1.2801, "lng": 36.8190 },
      "speedKmh": 17.2, "capacity": 6, "load": 1, "available": true,
      "stops": [{ "jobId": "...", "kind": "dropoff" }]
    }
  ]
}
```

`assignable` is false for a job that has to stay on its vehicle, because it was picked up or
assigned by something else. `busyUntil` is set while a vehicle is serving a stop. `speedKmh` is the
cruise speed scaled by what the fleet has made good on the roads so far, and `detourFactor` how much
longer roads have been than straight lines, so a drive takes about
`straight line * detourFactor / speedKmh`. New fields may be added within a version.

The answer gives the complete list of stops from now on for each vehicle that should change.
Vehicles left out keep theirs:

```json
{
  "version": 1,
  "plans": [
    { "vehicleId": "scenario-0", "stops": [
      { "jobId": "b", "kind": "pickup" }, { "jobId": "a", "kind": "dropoff" }, { "jobId": "b", "kind": "dropoff" }
    ] }
  ],
  "assignments": [{ "jobId": "c", "vehicleId": "scenario-1" }],
  "unassigned": [{ "jobId": "d", "reason": "waiting for a second order nearby" }]
}
```

`assignments` is a shorthand that puts a job after everything the vehicle already has.

Each job in an answer is checked on its own. What cannot be done is refused and the rest carried
out. The reason is shown on the job and counted by code: `unknown_vehicle`, `vehicle_unavailable`,
`unknown_job`, `job_closed`, `not_assignable`, `already_picked_up`, `assigned_twice`,
`duplicate_stop`, `missing_pickup`, `missing_dropoff`, `dropoff_before_pickup`, `over_capacity`,
`incomplete_plan` (the plan leaves out something on board; the vehicle keeps its old plan) and
`unroutable`. Stops served while the dispatcher was thinking are ignored.

When there is no usable answer, `EXTERNAL_DISPATCH_FALLBACK` assigns the waiting jobs, and the
round is counted as a failure: `timeout`, `unreachable`, `http_error` (any status but 2xx),
`redirect` (never followed) or `invalid_answer` (not JSON, not this format, or over 8 MB). The
fallback also takes a job whose plan was refused three times. With `none` jobs wait for the next
round. `refusedJobs` counts the jobs still waiting because the last plan for them was refused. The counts are under `external` in `GET /dispatch` and under `dispatch.external` in the
report of a headless run, and the `dispatch_fallbacks` assertion fails a run that needed the
fallback.

Headless runs wait for the answer without simulated time passing. A dispatcher whose answers depend
only on the request therefore gives the same report every time, however slow it is. In a live run
the vehicles keep driving meanwhile.

### Device Fault Injection

Faults are properties of the simulated **device** — a GPS tracker whose fix freezes, whose
clock is wrong, that retransmits, that reorders, that teleports, that runs out of battery.
That is a different concern from the adapter's realism engine, which models the **transport**
(correlated GPS noise, connectivity dropouts, jittered cadence). The two compose: a device
fault is injected before the telemetry ever leaves the simulator, so it is visible on the
WebSocket feed *and* in the adapter push.

Off by default. With `FAULTS_ENABLED=false`, or with no profile configured, the telemetry is
byte-for-byte what it was — no `timestamp` or `faults` fields appear on the wire.

| Fault           | What the device does                                                          |
| --------------- | ----------------------------------------------------------------------------- |
| `frozen_gps`    | Latches its last fix and replays it for a window while the vehicle moves on    |
| `clock_skew`    | Stamps fixes with a wrong (and optionally drifting) clock                      |
| `duplicate`     | Retransmits a sample it already sent, timestamp and all                        |
| `out_of_order`  | Withholds a sample so a newer one overtakes it on the wire                     |
| `battery_dead`  | Drains a battery and goes completely silent when it dies                       |
| `teleport`      | Reports a position it cannot be at, as a glitch or a sustained spoofing window |
| `gps_drift`     | Fix wanders around the truth (first-order Gauss-Markov per axis, `gpsDrift`)   |
| `signal_loss`   | Uplink drops samples (`signal`); with store-and-forward they arrive late, back-dated, oldest first |

A device that stops reporting altogether (a flat battery, or `signal` with a loss probability
of 1) sends nothing more to the adapter. The WebSocket feed gets its last fix once more, marked
`battery_dead` or `signal_loss`, so that a dashboard can tell it from a vehicle standing still.

A profile can also set `reporting: { periodMs, jitterMs }`: the device then reports on its own
cadence instead of on every simulation tick.

Each fault is reproducible under a fixed `FAULT_SEED`: every device draws from its **own**
`mulberry32` stream seeded from `(seed, vehicleId)`, so a fault sequence does not depend on
how many other vehicles exist or in what order they tick.

Two behaviours changed when conditions were added:

- Fault timing (frozen windows, battery drain, clock drift, held samples) follows the run's
  clock. A headless run with `FAULT_PROFILES` now ages its devices in simulated time, not
  wall time.
- While the fault layer is armed, the adapter push carries one snapshot sample for every
  vehicle that has no profile. A per-vehicle override alone no longer drops the rest of the
  fleet from the push.

**Where the faults show up**

- `update` WebSocket frames and recordings carry the device's sample, not the truth. One
  report can become several frames (a duplicate, or a withheld sample released behind a
  newer one) or none at all (dead battery). Note the broadcaster coalesces to the latest
  frame per vehicle per 100 ms flush, so duplicates and reordering are best observed on the
  adapter push.
- `GET /vehicles` serves each device's currently-reported fix, so a frozen or dead device
  does not appear to un-freeze whenever something polls it.
- The adapter push (`POST /sync`) carries the device samples **in emission order**, with
  duplicates and reordering intact, each with its own device `timestamp` and the applied
  faults under `metadata.faults`. This is the fidelity path for a downstream consumer
  testing against the stream.

#### `GET /faults`

Current configuration plus a live status snapshot.

#### `POST /faults`

Update the configuration at runtime. Every field is optional, so `enabled` can be flipped
without restating the profiles; `default: null` clears the fleet-wide profile. Toggling
`enabled` or changing `seed` discards all per-device state, so a reseeded run starts from a
clean device.

```bash
curl -XPOST localhost:5010/faults -H 'content-type: application/json' -d '{
  "enabled": true,
  "seed": 1337,
  "default": {
    "frozenGps": { "probability": 0.02, "minDurationMs": 5000, "maxDurationMs": 30000 },
    "clockSkew": { "offsetMs": 1500, "driftMsPerMinute": 10 }
  }
}'
```

#### `PUT /faults/vehicles/:id` · `DELETE /faults/vehicles/:id`

Set or remove one vehicle's profile. A per-vehicle profile **replaces** the fleet-wide
default for that vehicle rather than merging with it.

```bash
curl -XPUT localhost:5010/faults/vehicles/vehicle-7 -H 'content-type: application/json' -d '{
  "battery": { "initialPercent": 40, "drainPercentPerHour": 30, "dieAtPercent": 5 },
  "teleport": { "probability": 0.01, "radiusMeters": 2000, "holdMs": 10000 }
}'
```

#### `GET /faults/status` · `POST /faults/reset`

Live per-device state (frozen/teleporting/dead counts, withheld samples, queue depth,
cumulative trigger counts), and a reset that clears that state while keeping the
configuration — how a repeatable run is started over from a known device state.

Profile bodies go through the same zod schemas that validate `FAULT_PROFILES` at startup,
and unknown keys are **rejected**: a mistyped fault name would otherwise leave an operator
believing a fault was armed when it was not. A malformed `FAULT_PROFILES` aborts startup for
the same reason.

### Conditions

A condition is one situation applied to a set of vehicles for a while: weak signal across a
fleet, GPS drift on the trucks, a low battery on one device, a vehicle parked until someone
resumes it. Any number can be in force at once, and a vehicle under several gets all of them.

- **Effects.** `faults` takes any fault profile group (`signal`, `gpsDrift`, `battery`,
  `reporting`, `frozenGps`, ...). `park` holds the vehicle where it is: speed 0, its route kept
  and resumed afterwards, stationary fixes that wander like a receiver at rest
  (`jitterMeters`, default 3). A parked vehicle is never picked for a job.
- **Layering.** A vehicle's effective profile is its base profile (`FAULT_PROFILES` /
  `POST /faults`) with each active condition laid on top, group by group, in creation order. A
  later condition that sets `signal` replaces an earlier `signal` but leaves `battery` alone.
  Park's stationary wander sits below any explicit `gpsDrift`.
- **Targets.** `all`, `vehicleIds`, `fleetIds` and `vehicleTypes` are a union. `fraction`
  keeps a deterministic share of the matched vehicles, hashed from `FAULT_SEED`, the
  condition's `id` (or, without one, its content) and the vehicle id, so re-running a
  scenario picks the same vehicles. The seed is read when the condition starts; changing it
  later does not move a running condition onto other vehicles. Once a condition has started,
  its `vehicleIds` (in `GET /conditions` and on the `conditions` channel) lists the vehicles
  it holds, re-sent when vehicles come, go or change fleet.
- **Time.** `delayMs` and `durationMs` count from creation (for `CONDITIONS`, from the first
  simulation tick; until then the condition is listed as `pending`). Without `durationMs` a
  condition lasts until removed. Headless runs use simulated time. Pausing a scenario does
  not pause condition timers.
- **Uplink recovery.** When the condition that took a device's uplink down ends, the
  samples it buffered go out on its next report, ahead of the fresh one, and reach the
  adapter push exactly once.
- **Arming.** Conditions arm the fault layer on their own; `FAULTS_ENABLED` is not needed. They
  share `FAULT_SEED`, so a seeded run is reproducible. They survive a simulation reset.

```bash
# 30% of the north fleet loses 40% of its uplink for 10 minutes, buffering what it misses
curl -XPOST localhost:5010/conditions -H 'content-type: application/json' -d '{
  "id": "north-weak-signal",
  "target": { "fleetIds": ["north"], "fraction": 0.3 },
  "faults": { "signal": { "lossProbability": 0.4, "storeAndForward": true } },
  "durationMs": 600000
}'

# Vehicle 7 parks, drifts, and runs on a low battery, all at once
curl -XPOST localhost:5010/conditions -H 'content-type: application/json' \
  -d '{ "id": "v7-parked", "target": { "vehicleIds": ["7"] }, "park": {} }'
curl -XPOST localhost:5010/conditions -H 'content-type: application/json' -d '{
  "target": { "vehicleIds": ["7"] },
  "faults": {
    "gpsDrift": { "sigmaMeters": 8, "tauSeconds": 30 },
    "battery": { "initialPercent": 15, "drainPercentPerHour": 10, "dieAtPercent": 3 }
  }
}'

# Resume vehicle 7
curl -XDELETE localhost:5010/conditions/v7-parked
```

#### `GET /conditions` · `POST /conditions` · `DELETE /conditions`

List, create (201, or 409 on a duplicate `id` or once 1000 conditions are held) and clear
conditions. Ids are generated (`c1`, `c2`, ...) when omitted, and restart after a clear.

#### `GET /conditions/:id` · `DELETE /conditions/:id`

Read one condition, or end it now (for a park condition: resume).

Every change, including an expiry, is broadcast on the `conditions` WebSocket channel with the
whole list. Scenarios can drive conditions too, with the `add_condition`,
`remove_condition` and `relocate_vehicle` actions; conditions a scenario added are removed
when it is stopped, reset or completes.

### Start Points and Relocation

By default vehicles spawn at random. A start point places them instead, snapped to the
nearest road node. The first one stands there and the others line up at the kerb along the
roads from there on, so that no two stand in the same place:

```json
[
  { "vehicleTypes": ["ambulance"], "position": [-1.2921, 36.8219], "spreadMeters": 300 },
  { "vehicleIds": ["0"], "position": [-1.30, 36.80], "heading": 90, "destination": [-1.26, 36.85] }
]
```

- Matching goes by specificity: a `vehicleIds` entry beats a `vehicleTypes` entry, which beats
  an `all` entry. A match also wins over a position supplied by the adapter's roster.
- `spreadMeters` scatters the matched vehicles around the point, deterministically per vehicle
  under `FAULT_SEED`. `heading` takes the road leaving the node closest to that bearing.
  `destination` is the first trip; after it the vehicle wanders as usual. With both, the
  route to the destination picks the first road, so the destination wins.
- Set them at boot with `START_POINTS`, or at runtime with `PUT /start-points`
  (`{ "startPoints": [...] }`), which applies to vehicles placed from then on (the next
  reset, a scenario spawn). A position outside the road network is refused: `START_POINTS`
  aborts startup, the REST calls answer 400, a `relocate_vehicle` action fails.
- Vehicles with the same destination do not stand on top of each other either: the later ones
  are drawn up to 40 m short of it (`laneOffset`). Their `position` is the destination.
- `POST /vehicles/:id/relocate` (`{ position, heading?, destination? }`) moves a vehicle that
  is already on the map. It drops the vehicle's route and any position fault the device had
  latched (a frozen fix, a teleport), and answers 409 while the vehicle is on a job; the
  `relocate_vehicle` scenario action refuses the same way.

Combine a start point with a park condition to keep vehicles at a depot until released.

### Observability

#### `GET /metrics`

Prometheus text exposition of all registered collectors: default Node process metrics
(event-loop lag, heap, GC, handles) plus simulator-specific WebSocket, adapter-sync, and
HTTP-request metrics. Collectors live in `src/metrics.ts`; the route is in
`src/routes/metrics.ts`. Domain modules call thin increment/observe hooks rather than
importing `prom-client` directly, keeping all collector definitions in one place.

When the adapter is enabled, the adapter HTTP client forwards the caller's correlation id
as the `x-request-id` header (`src/modules/Adapter.ts`), so the correlation chain stays
continuous across the simulator → adapter hop.

## WebSocket API

Connect to `ws://localhost:5010` for real-time updates.

**Message Types** (non-exhaustive): `vehicle`/`vehicles`, `status`, `clock`, `options`, `heatzones`, `direction`, `traffic`, `signals` (only on request, see [Traffic model](#traffic-model)), `analytics`, `waypoint:reached`, `route:completed`, `vehicle:rerouted`, `incident:created`, `incident:cleared`, `geofence:event`, `geofences`, `fleet:created`/`fleet:deleted`/`fleet:assigned`, `scenario:*`, `replay:status`, `generate:progress`/`generate:complete`/`generate:error`, `faults:config`, `reset`.

A `direction` message carries the whole route, 50 to 340 kB of edges depending on the map, and `reset` carries every route. A
client that does not need them all can send `{"type":"subscribe","filter":{"routeEdges":false}}`: the
messages then come with `edges` empty. Read one route from `GET /directions/:vehicleId`.
`GET /directions` lists them all without edges; `?edges=true` adds them, which can be more than a
gigabyte with a large fleet.

Beyond the endpoints shown above, the API also exposes incidents (`/incidents`), geofences (`/geofences`), fleets (`/fleets`), jobs (`/jobs`), device faults (`/faults`), analytics (`/analytics/*`), traffic (`/traffic`, `/traffic/signals`, `/traffic/stats`, `/traffic-profile`), clock (`/clock`), speed limits (`/speed-limits`), water, parks and land use (`/land`), optional 3D building tiles (`/buildings`, `/buildings/:z/:x/:y`), recording, replay (`/replay/status`), scenarios, and state persistence (`/state/save`, `/state/restore`, `/state/snapshots`). See the OpenAPI/Scalar reference served by the app for the full set.

## API Specifications

Two specs describe the simulator's surface, both at the app root:

- `openapi.yaml` — the REST API (OpenAPI 3.0.3). Served raw at `/api-docs.yaml` and
  rendered by Scalar at `/api-docs`.
- `asyncapi.yaml` — the WebSocket surface (AsyncAPI 3.0.0). Every message type, its
  wire `type` discriminator and its payload, with payload shapes shared with
  `openapi.yaml` wherever the same type is served over both transports.

Both are hand-maintained, so `npm run check:api-specs` (from the repo root, and a
required CI step) compares them with the code: OpenAPI paths against the routes Express
registers, AsyncAPI messages against the WS union in `packages/shared-types/src/ws.ts`,
and both version stamps against this package's version. Any drift fails the build.

## Docker Usage

Run these from the monorepo root.

### Build and Run

```bash
docker build --target simulator -t moveet-simulator .
docker run -p 127.0.0.1:5010:3000 -v moveet-maps:/data/maps moveet-simulator
```

The map library is kept in the `moveet-maps` volume and starts with the bundled demo map. To import a
`network.geojson` into an empty library, also mount it at
`/repo/apps/simulator/data/network.geojson`.

### Using Docker Compose

```bash
docker compose up --build
```

## Development

### Start Development Server

```bash
npm run dev
```

### Build

```bash
npm run build         # tsc + build:worker
npm run build:worker  # bundle the worker threads only
```

The worker threads are pre-bundled with esbuild into self-contained files
(`scripts/build-worker.mjs`): `dist/workers/pathfinding-worker.cjs` (the pathfinding pool) and
`dist/workers/graph-build-worker.cjs` (builds the graph for a map switch off the main
thread, so the server keeps answering while a new map loads). The workers import the
shared A\* cost/heap modules and OSM-tag parsers via extensionless ESM specifiers that plain
Node (and tsx, whose loader does not propagate into `worker_threads`) cannot resolve
from raw `.ts`; bundling inlines them into one dependency-free CJS file. `build:worker` is
chained into `build`, `predev`, and `pretest`, and both are always launched from the
`.cjs` (dev, vitest, and prod).

### Pathfinding Kernels (`PATHFINDING_KERNEL`)

The main thread writes the road graph into flat arrays in shared memory
(`src/modules/pathfinding/roadTables.ts`), and the pathfinding workers search it in one of four ways:

- `hierarchy` (default): a customizable contraction hierarchy, searched by `kernel/cch.blood`,
  written in Blood and compiled to WebAssembly.
- `hierarchy-typescript`: the same, searched by `src/modules/pathfinding/cch/query.ts`.
- `blood`: A\* with landmarks, `kernel/search.blood`.
- `typescript`: the same A\*, `src/modules/pathfinding/flatSearch.ts`.

The hierarchy (`src/modules/pathfinding/cch`) is prepared once per map, by the first worker, which
shares it with the others: roads are ranked, the less important ones contracted first, and shortcuts
added over them. A search then only climbs from both ends, which visits a few hundred states instead of tens of
thousands. Closures, weather and learned speeds change the price of shortcuts, not the shortcuts, so
a change is worked in before the next search: a few edges on their own, more than one in a hundred by
pricing everything again. Each combination of barred road classes has prices of its own; four are kept.

On a city of 294,000 nodes the preparation takes about two seconds and pricing everything
again about 0.1 s. In return a route takes about 0.05 ms instead of 2 to 3 ms. On a small map, or
for a handful of routes, A\* is ready sooner.

All four find the cheapest route under the same conditions. `blood` and `typescript` return the same
route as the main-thread search, edge for edge. The two `hierarchy` kernels agree with each other in
the same way, but between routes that cost exactly the same they may choose another one than A\*. If
the WebAssembly module cannot be loaded, or traps during a search, the worker carries on with the
TypeScript twin and the simulator logs one warning.

Blood is a pre-alpha language, so the compiled `kernel/pathfinding.wasm` is committed and
nobody needs its toolchain to build or run the simulator. `build:worker` copies it to
`dist/workers/pathfinding-kernel.wasm`. To change the kernel, edit both implementations, then
rebuild with the pinned compiler (Blood 0.0.25) and `wasm-ld` installed:

```bash
npm run build:kernel  # check, test and compile kernel/*.blood, update kernel/kernel.json
npm run check:kernel  # verify the committed binary against its sources (also run by the tests)
npm run bench:pathfinding -- <map.geojson>  # race the A* implementations on a map of yours (minutes on a large one)
npm run bench:hierarchy -- <map.geojson>    # check the hierarchy against A* and time its phases
```

### WebSocket Gateway (optional, `WS_TRANSPORT=redis`)

```bash
npm run dev:gateway    # gateway with hot-reload (tsx watch)
npm run start:gateway  # the same without reloading (NODE_ENV=production)
```

When `WS_TRANSPORT=redis`, the simulator publishes serialized broadcast envelopes to the
`WS_PUBSUB_CHANNEL` Redis channel, and this standalone gateway (`src/ws-gateway.ts`, listening
on `WS_GATEWAY_PORT`, default 5020) subscribes and runs the per-client fan-out against its own
WS server, so client count scales independently of the simulation thread. Requires `REDIS_URL`.
See "Scaling WebSocket Clients" below for when to enable it and load-test results.

### Run Tests

```bash
npm test
```

### Scenario Harness (scenario-as-code with assertions)

A scenario file in `data/scenarios/` can carry an `assertions` array, which turns it into a
regression test the simulator grades against itself. The runner is headless and drives
simulated time in explicit steps (no wall-clock timers), so a one-hour scenario grades in
seconds and exits non-zero when an assertion fails — suitable for CI.

```bash
npm run scenario -- dispatch-regression --vehicles 30
npm run scenario -- ./my-scenario.json --seed 7 --max-seconds 600 --report report.json
```

The packaged CLI (`moveet run <scenario>`, see `packages/cli`) and the GitHub Action take the same
options and need nothing from this repo at run time.

| Option | Effect |
|---|---|
| `--vehicles <n>` | Synthetic fleet seeded before the timeline (default 0) |
| `--step-ms <n>` | Simulated ms per step (default 1000) |
| `--seed <n>` | RNG seed (default 1) |
| `--max-seconds <n>` | Cap the simulated window, overriding the scenario's `duration` |
| `--network <path>` | Road network, or `bundled` for the demo map. Default: the active library map if there is one, else bundled |
| `--allow-off-map` | Snap positions outside the map to its edge. Without it such a scenario exits `2` |
| `--require-assertions` | Fail a scenario that has no assertions |
| `--report`, `--junit`, `--markdown <path>` | Write the full JSON report, JUnit XML, or a Markdown summary |
| `--json` | Print the JSON report instead of a summary |
| `--record <path>` | Save a recording of the run |
| `--record-on-failure <path>` | Save one only when the run fails |
| `--strategy <name>` | Dispatch every job by `nearest`, `best_eta`, `insertion` or `external`, whatever the scenario says |
| `--dispatch-url <url>` | Your own dispatcher; also the default strategy unless `DISPATCH_STRATEGY` says otherwise. Its token goes in `EXTERNAL_DISPATCH_TOKEN` |
| `--dispatch-timeout-ms <n>`, `--fallback <name>` | As `EXTERNAL_DISPATCH_TIMEOUT_MS` and `EXTERNAL_DISPATCH_FALLBACK` |
| `--adapter <url>` | Push the fleet's telemetry to an adapter (`POST <url>/sync`) after every step |
| `--pace <n>` | Simulated seconds per real second; `0` is as fast as possible. Default: `1` with `--adapter`, else `0` |

Exit codes: `0` every assertion held, `1` an assertion failed, a scenario action threw, a route search
broke down or telemetry pushes failed, `2` the scenario could not be run (bad arguments, unreadable or invalid file,
missing or wrong network, adapter unreachable).

A scenario with no assertions exits `0` but is reported as "nothing was graded": `verdict` is
`ungraded` in the JSON report (`passed` only means that nothing failed) and the JUnit case is
`skipped`.

To replay a recording, copy it into the simulator's `recordings/` directory, activate the map the
run used, and open it from the UI's recordings list. With `PERSISTENCE_ENABLED=true` that list comes
from the database and will not show a copied file; `POST /replay/start` with
`{"file": "<name>.ndjson"}` works either way.

If the adapter sets `API_TOKEN`, put the same value in `ADAPTER_API_TOKEN` (`adapter-token` in the
GitHub Action, `docker run -e ADAPTER_API_TOKEN` for the image).

With `--adapter`, fix times are simulated time counted from the moment the run started, so they read
as "now" at pace 1 and run ahead of the clock at a higher pace. Device faults and conditions apply to
the pushed telemetry as they do in a live run. A failed push is retried twice, and one that still
fails, or that only some of the adapter's sinks accepted, fails the run.

Assertion types (all optional fields have defaults):

| Type | Fields | Holds when |
|---|---|---|
| `all_jobs_completed` | — | every job the scenario created reached `complete` |
| `job_completion_rate` | `atLeast` (0–1) | completed/created is at least `atLeast` (a run with no jobs scores 1) |
| `job_failures` | `atMost` (default 0) | no more than `atMost` jobs ended `failed` |
| `job_eta_percentile` | `percentile` (95), `leg` (`pickup`\|`dropoff`), `lessThanSeconds` | that percentile of assignment ETAs is under the threshold (fails if no job was ever assigned) |
| `no_stranded_vehicles` | `idleSeconds` (120) | no vehicle stayed at the same position for longer than `idleSeconds` of simulated time |
| `fleet_avg_speed` | `atLeastKph`, `atMostKph` (optional) | the fleet-mean speed is inside the band |
| `late_jobs` | `atMost` (default 0) | no more than `atMost` jobs had a stop reached after its window or passed their SLA |
| `job_wait_percentile` | `percentile` (95), `lessThanSeconds` | that percentile of the time jobs really waited for a vehicle, from creation or the opening of the pickup window, is under the threshold (a job never reached waits until the run ends) |
| `dispatch_fallbacks` | `atMost` (default 0) | no more than `atMost` `external` jobs were assigned by the fallback |

Every assertion also accepts `label` to override the generated description. Scenarios can
dispatch work with the `create_job` action (pickup + dropoff + `strategy`), which is what the
job assertions grade.

Scenario files are listed by `GET /scenarios` and saved by `POST /scenarios/files`, which takes a
plain file name and answers 409 instead of replacing a file, unless `overwrite` is set.
`GET /scenarios/schema` returns the format as JSON Schema and `POST /scenarios/validate` checks a
draft without loading it, listing each problem with its path. A top-level `variables` object is
accepted for older files but has no effect, since nothing in a scenario can refer to it: validating,
listing or loading such a file returns a warning, and the harness prints one on stderr. Vehicles from
`spawn_vehicles` get the ids `scenario-0`, `scenario-1` and so on, whatever else is on the map.
`POST /scenarios/convert` turns a recording into a scenario: requested trips become `dispatch`
events and incidents become `create_incident`. Vehicles are referred to by id and are not spawned,
so run the result against a fleet with the same ids.

A scenario played live from the UI is graded by the same evaluator. `GET /scenarios/status`
reports the result under `run`, and the `scenario:completed` and `scenario:stopped` messages
carry it. A run with no assertions, or one stopped early, is `not_graded`, never `passed`. A
live run shares its world with whatever came before, so it is measured from its own start: only
jobs the scenario created count, and speed and distance are what vehicles did during the run.
As in the harness, it does not pass if an event or a route search failed while it ran.

`POST /scenarios/start` takes an optional `strategy` for every job of the run, a `vehicles` count to
start with a fresh fleet of that size (not when the fleet comes from the adapter) and a
`speedMultiplier` for the tempo. Strategy and tempo from before the run are back when it ends.
`GET /scenarios/start-options` lists the strategies there are; `external` is one of them only when
`EXTERNAL_DISPATCH_URL` is set, which no route can do.

A live run is paced by real time and shares its world, so two of them differ and it takes no seed.
`POST /scenarios/repeatable-run` runs the loaded scenario from a `seed` instead: in a process of
its own, on the active map, as fast as it can, with the runner behind `moveet run`. The same seed,
scenario, map and settings give the same numbers (with an external dispatcher, only if that
answers the same). It uses the server's configuration, not options changed at runtime. Progress comes on
`scenario:repeatable`, `DELETE` cancels it, and the result joins the history below. Each run in
the history has a `setup`: live or repeatable, strategy, and vehicles at the start.

Finished runs are listed by `GET /scenarios/runs` with their verdict, map and start time;
`GET /scenarios/runs/:id` adds metrics and assertion results, and `DELETE` removes one. With
`PERSISTENCE_ENABLED=true` the newest `SCENARIO_RUN_HISTORY_LIMIT` runs (500 by default) are kept in
the state database: each finished run drops whatever is over the limit. Without persistence the last
50 are kept in memory until the simulator restarts.

The run is reproducible: the same scenario, seed, network and options give a byte-identical
report, however busy the machine is. Every simulation draws from its own seeded streams, starts
at a fixed date (07:00 UTC on 2024-01-01) and applies routes at the end of the step that asked
for them, in the order they were asked for. Wall time is therefore not part of the JSON report.
Recordings made by headless generation are reproducible in the same way.

The report has a `routing` section: how many route searches were `requested`, `routed`, ended
without a route (`noRoute`), were `superseded` or `failed`, and which vehicles were still
without a route at the end (`unroutedVehicles`, `unroutedVehicleIds`). A run with failed
searches does not pass, whatever its assertions say.

Running the CLI with `node` directly skips the step that builds the pathfinding worker. If it
is missing, the run stops at once and names the command to run (`npm run build:worker`).

When more than a tenth of the fleet had no route at the end, `routing.warning` says so. The
usual cause is the map: exports are clipped at the edge of the area, which leaves one-way roads
that can be entered and never left. Vehicles therefore spawn in, wander in and pick
destinations from the main part of the map only, the largest area where every place can be
reached from every other. A vehicle you place outside it stays where you put it and keeps
driving there. It joins the main part if a road leads back, and otherwise asks for a route less
and less often.

### Comparing dispatch strategies

```bash
npm run benchmark -- delivery-day
npm run benchmark -- delivery-day --strategies insertion,external --dispatch-url http://127.0.0.1:8080 --report result.json
```

This runs the same seeded scenario once per strategy and prints a table: jobs done, late jobs, mean
and 95th percentile wait for the pickup, distance driven for jobs, the part of it driven empty,
utilisation (share of the fleet's time with a job) and how long your dispatcher took to answer.
`moveet benchmark` does the same from the packaged CLI, and `--help` lists the options.

- Every job uses the strategy under test, whatever the scenario says, except those with a
  `vehicleId`.
- Vehicles without a job hold their position. Roaming ones (`--idle roam`) would start their next
  job from wherever chance took them.
- In the JSON report `results` is the same for the same seed and input. Real time is kept apart in
  `timing`.
- It exits `1` when a run is no fair basis for comparison: a scenario action or a route search
  failed, the fallback did part of your dispatcher's work, or refused plans left jobs undone. A
  warning says which. Jobs that ran out of time do not count.

`delivery-day` has 48 jobs for 8 vans on the bundled demo map, in realistic traffic whatever
`TRAFFIC_MODEL` says. It is hard enough that `nearest` is late for about a quarter of the jobs. One
seed is one day, so compare several before you conclude anything.

### Simulated time

Live and headless runs share one engine (`src/modules/SimulationEngine.ts`) that advances the
clock, timers, vehicles, incidents, jobs, conditions and traffic together, in steps of at most
one simulated second.

- The speed multiplier (`POST /clock`) scales the whole simulation: at 10x vehicles cover ten
  times the distance per real second. Clients still get one update per vehicle per
  `UPDATE_INTERVAL`.
- When the machine cannot keep up, simulated time slows down; steps never get longer and
  vehicles never jump. The log says so, and `achievedMultiplier` in the `status` and `clock`
  messages gives the speed really reached.
- Routes are searched in real time. Simulated time waits for a search that has taken 10 simulated
  seconds, so vehicles do not lose their way at high speed.
- Job SLAs and dwells, incident expiry, condition windows and live scenarios are measured in
  simulated time, so they wait while the simulation is stopped. Compare their timestamps with
  `timeline` in the `status` and `clock` messages, not with the wall clock.
- Geofence crossings are found along the way driven in every step, so their number does not
  depend on the multiplier, and each event carries the simulated time of its own crossing.
- A live run is not reproducible: its routes apply when they arrive.

New per-step behaviour is registered with `vehicleManager.engine.addSystem`. It should schedule
on `vehicleManager.timers` and draw from `vehicleManager.random.stream("name")`.
`src/simulation/Simulation.ts` builds a complete simulation with its own clock, seed and
settings, so several can run in one process.

### Traffic model

`TRAFFIC_MODEL` sets how vehicles drive. `POST /options` changes it while the simulation runs, and a
scenario file can choose with a top-level `"trafficModel"`, which stays in force after the run.

- `realistic` (default): vehicles stop at red signals, stop signs and give-way signs, give way to
  traffic on a roundabout, slow down for corners and keep a safe distance to the vehicle ahead, also
  when that one is several road segments further on.
- `simple`: every vehicle drives at its own speed, slowed by a formula that counts the vehicles on the
  same road segment. Signals and other vehicles do not stop it. Use it to compare with runs made
  before the realistic model existed.

How the realistic model works (`src/modules/traffic`):

- **Following** uses the Intelligent Driver Model of Treiber, Hennecke and Helbing (2000) in the
  improved form of Treiber and Kesting (2013). Vehicles overtake only where the road has a second
  lane in their direction, taken from the OSM `lanes` tag.
- **Signals** come from OSM `highway=traffic_signals` nodes. OSM has no timings, so each junction gets a
  fixed plan: one phase per road, longer green for bigger roads, an amber and an all-red in between.
  The offsets come from the seed. Signals less than 30 m apart work as one junction.
- **Signs** count only where OSM has a `stop` or `give_way` node. Unsigned junctions have no priority
  rule: whoever arrives first goes, and two vehicles never take the same gap.
- **Crossing traffic does not collide or wait.** Streams that share no road segment pass through each
  other inside a junction, and there is no wait for oncoming traffic when turning.
- **Standing vehicles** (at a stop, parked, relocated or just spawned) are at the kerb and block nobody.
  They join when there is a gap. After 20 seconds the traffic lets them in.
- **Gridlock**: every five seconds the simulator looks for vehicles that wait for each other in a circle
  and have stood for ten seconds or more. Every second one pulls over to the kerb for at least 30
  seconds, and for two minutes nobody else may enter the road they were on. Vehicles are never moved
  or removed.
- **Lanes** are for the eye. A vehicle's position is its front bumper on the middle of the road, and
  distances, geofences and the adapter work with that. `laneOffset` in `GET /vehicles` and in the
  WebSocket feed is what to add to draw it in its lane, on the driving side, rounded through junctions,
  behind the stop line and at the kerb while it stands. Vehicles with a device fault profile have none.
- **Standing vehicles** say why in `standing`, next to `laneOffset`: a signal, a queue, a sign, a
  closed road, no gap to join the traffic, a stop at the destination, or no route.
- **Closed roads** can leave no way out of the stretch before them, on a one-way road back to the last
  junction. Vehicles caught there wait in line at the closure until it is lifted. Others do not turn
  into it, unless they were dispatched there.
- **Load**: far more vehicles than the roads can carry still jam. 2000 vehicles on the demo map keep
  moving, but trips take over three times their ETA, and a vehicle at the kerb can wait half an hour.

ETAs use the model's own expected delays at signals, signs and turns. They do not predict queues.
Route choice still uses the average delay per signal it always did.

`GET /traffic` returns how traffic runs on the roads (`src/modules/traffic/RoadState.ts`), in stretches of
some 250 m per direction. The level compares the speed of the vehicles there over the last two minutes
with free flow: free, slow below 67%, heavy below 50%, jammed below 30%, the limits the Highway Capacity
Manual sets for urban streets. A level changes only once the speed is 4 points past a limit. It gets worse
at once, but better only after two minutes, longer than a signal cycle. Waiting for a signal counts only
once it takes longer than a whole cycle, but five vehicles or more in the queue make the road slow where
they stand. Fewer than three vehicles do not decide a road on their own: the less there is to see, the
more the time of day, heat zones, weather and incidents do. A closed road has a level of its own, from
the junction before the closure to the one after it. Main roads (tertiary and up) are always listed, smaller ones only while they are slow or closed. `traffic`
messages then carry the roads that changed. Each has a `seq` one higher than the last; when one is
missing, read `GET /traffic` again.

`GET /traffic/stats` returns stops, time lost at signals and the longest queues since the last reset.
Scenario reports carry the same figures under `metrics.traffic`. `GET /traffic/signals` returns every
signal with its plan, colours and queues. To follow the colours, subscribe with
`{"type":"subscribe","filter":{"signals":true}}`, then read `GET /traffic/signals` once. `signals`
messages carry `[id, state]` for the signals that changed, once a second. The state has one letter per
phase (`G`, `Y` or `R`).

### Lint & format

Linting and formatting are handled repo-wide by **Biome**; run from the monorepo root
(there are no per-app lint/format scripts):

```bash
npm run lint      # Biome lint
npm run format    # Biome format (write)
```

## Scaling WebSocket Clients

The default (`WS_TRANSPORT=inprocess`) fan-out (delta filtering, bbox filtering,
backpressure, encoding and the ping/pong heartbeat, all in `ClientFanout`) runs on the
simulation's own event loop, once per flush: after every tick of the simulation, and at up to
10 Hz for what changes in between. Clients with the same
`subscribe` filter and encoding are served from one filtered, encoded buffer, so the cost
follows the number of distinct filters rather than the number of clients. It still competes
with the simulation tick for the same thread, and dashboards that each send their own
viewport bbox count as distinct.

### Binary vehicle frames

A client that connects with the WebSocket subprotocol `moveet.vehicles.v1` receives vehicle
batches as binary frames of 20 bytes per vehicle; everything else stays JSON text on the same
socket. The dashboard does this by default. Clients that offer no subprotocol are unaffected
and keep getting JSON. The layout is specified in `asyncapi.yaml` (`vehiclesBinary`), and
`VehicleFrameReader` in `@moveet/shared-types` turns frames back into vehicle objects:

```ts
const reader = new VehicleFrameReader(); // one per connection
const ws = new WebSocket("ws://localhost:5010", [BINARY_VEHICLES_PROTOCOL]);
ws.binaryType = "arraybuffer";
ws.onmessage = ({ data }) => {
  const vehicles = typeof data === "string" ? JSON.parse(data).data : reader.read(data);
};
```

Each frame also carries the time it is for, the corners the vehicles went around, which of them
were moved rather than driven, and which of them the filter has begun to leave out. That is what
the dashboard draws even motion from. A client that ignores it still has every position.

It works the same through the Redis gateway, which does the encoding for its own clients.

### When to enable `WS_TRANSPORT=redis`

Switch to the Redis transport when you need to scale **WebSocket client count**
independently of the simulation (e.g. serving many dashboard/observer connections, or
horizontally scaling fan-out across multiple gateway processes/pods). It does not help if
the bottleneck is vehicle count or simulation tick rate — those still run on the simulator
process regardless of transport.

Rough guidance from the load test below: the in-process fan-out is comfortably cheap up to
several hundred concurrent clients at a 70-vehicle fleet (see numbers below). Reach for
`WS_TRANSPORT=redis` once you expect to exceed roughly **200-500 concurrent WS clients**,
need to run fan-out on hardware separate from the simulation, or want to scale the gateway
horizontally behind a load balancer.

### What it requires

- A Redis (or Redis-compatible, e.g. Redpanda's Kafka-compatible brokers do NOT work here —
  this specifically needs Redis pub/sub) instance reachable from both the simulator and the
  gateway process.
- Environment variables (see `.env.example` / Configuration Options above):
  - `WS_TRANSPORT=redis` on the simulator.
  - `REDIS_URL` — required on **both** the simulator (publisher) and the gateway
    (subscriber) when `WS_TRANSPORT=redis`; a zod refine in `config.ts` fails startup fast
    if it's missing.
  - `WS_PUBSUB_CHANNEL` (default `moveet:ws:broadcast`) — must match between simulator and
    gateway (it does by default; only change both together).
  - `WS_GATEWAY_PORT` (default `5020`) — the port the standalone gateway listens on for its
    own WS clients.
- The standalone gateway process running (`npm run dev:gateway` / `start:gateway`, or the
  `ws-gateway` Docker Compose target — see `docker compose --profile scale up`). `ioredis`
  is lazy-imported only when this transport is selected, so the default in-process path has
  no Redis dependency.
- Clients connect to the **gateway's** port (`WS_GATEWAY_PORT`), not the simulator's, once
  the gateway is in front of them.

When `WS_TRANSPORT=redis`, the simulator no longer runs `ClientFanout` itself — it hands off
a lightweight `RedisPubSubTransport` that only serializes once and publishes, so its own
event loop cost per flush stops scaling with client count. The gateway (a separate process,
scalable independently) runs the same `ClientFanout` engine against its own clients.

### Load test results

`src/__tests__/ClientFanoutLoad.test.ts` exercises `ClientFanout.fanoutVehicles` directly
(mocked WebSocket clients, no real sockets, no external Redis — the same mocking boundary
`WebSocketBroadcaster.test.ts` uses) at increasing client counts with a fixed 70-vehicle
fleet, and measures per-flush wall-clock time:

| Clients | Per-flush time (mocked) |
| ------- | ----------------------- |
| 10      | ~0.18 ms                |
| 50      | ~0.64 ms                |
| 100     | ~1.23 ms                |
| 200     | ~2.06 ms                |
| 500     | ~5.63 ms                |

(Measured locally; exact numbers vary by machine — see the test file for the harness and
re-run with `npm test -- ClientFanoutLoad` to reproduce. The table predates shared encoding,
which mostly removes the client count from the cost when filters are equal.)

For real sockets, larger fleets and binary frames, run `npm run bench:fanout` from the
monorepo root.

These numbers use mocked sends (no real socket I/O, no OS-level backpressure) and are a
**lower bound** — real deployments will see higher per-flush cost from actual `send()`
syscalls and network stack overhead. Even so, at 500 clients the measured cost is under 6ms
against a 100ms flush budget (10 Hz), i.e. roughly 6% of one flush interval, so the
in-process transport has meaningful headroom in the low hundreds of clients before it
becomes worth moving fan-out off the simulation thread.

**Recommendation:** stay on `WS_TRANSPORT=inprocess` (default) below ~200 concurrent
clients. Between ~200-500, monitor `/metrics` (WS flush duration, event-loop lag) under
real load before deciding. Above ~500 concurrent clients, or if the simulation thread shows
event-loop lag correlated with WS flushes, switch to `WS_TRANSPORT=redis` and run the
gateway as an independently-scaled process.

## Architecture

This is a ~40-module, EventEmitter-based system. `src/index.ts` mounts the Express routes and WebSocket server; `src/setup/eventWiring.ts` is the single hub that forwards every module's events to the `WebSocketBroadcaster` and recording layer.

```
                 HTTP + WebSocket API (src/routes, src/setup)
                                │
                       SimulationController  ──────────────►  ReplayManager
                                │                              ScenarioManager
                                ▼                              GenerationManager / HeadlessRunner
                          VehicleManager (facade)
        ┌──────────────┬───────────┴───────────┬───────────────┐
        ▼              ▼                        ▼               ▼
  VehicleRegistry  RouteManager            GameLoop      AdapterSyncManager ──► Adapter
  (+ spatial idx)   │  (physics, routes)   (tick)        AnalyticsAccumulator
                    ▼
                RoadNetwork  ──► pathfinding/{cost,heap}  +  PathfindingPool ─► pathfinding-worker (threads)
                    │
        ┌───────────┼───────────┬───────────┬──────────────┐
        ▼           ▼           ▼           ▼              ▼
  HeatZoneManager TrafficManager IncidentManager GeoFenceManager  (domain features)

  TrafficFlow (signals, queues, car following: speeds for RouteManager)

  StateStore + PersistenceManager (SQLite snapshots + analytics_history)
  WebSocketBroadcaster (batched vehicle updates)
```

`RoadNetwork` is a facade over `src/modules/roadnetwork/{GraphBuilder, PathfindingEngine,
SpatialIndex, types}`, where graph construction, main-thread A\* pathfinding, the spatial
indexes, and the OSM-tag parsing are split into focused units behind it.

`WebSocketBroadcaster` keeps the de-duping buffer and flush timer but delegates egress to a
`BroadcastTransport` (`src/modules/ws/`): `InProcessTransport` (default) and
`RedisPubSubTransport` both drive the shared `ClientFanout` engine, the latter from the
standalone gateway process.

See `CLAUDE.md` for a fuller module breakdown.

## Troubleshooting

### Application won't start

It stops with a message that names the variable it cannot use. The variables come from the environment
and from `.env`, if there is one. No map is needed: an empty library starts on the bundled demo map.

### Vehicles not moving

- Ensure simulation is started: `POST /start`
- Check vehicle count: `GET /vehicles`
- Verify GeoJSON has valid road network

### High memory usage

10,000 vehicles on a city map of 49 by 32 km with 294,000 nodes need about 1.4 GB of heap. Most of
that is the map and the active routes, so a smaller map helps as much as fewer vehicles.

- Reduce number of vehicles
- Increase `UPDATE_INTERVAL`
- Check for memory leaks in logs

## License

MIT
