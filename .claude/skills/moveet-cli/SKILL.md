---
name: moveet-cli
description: Use when running Moveet from the command line - writing or running a fleet scenario (moveet run, scenario JSON, assertions, seeds), comparing dispatch strategies or testing your own dispatcher (moveet benchmark), sending simulated vehicle telemetry to a fleet backend, adding a fleet simulation check to CI, preparing a city map, or finding out why a run failed, was not graded, exited 2 or left vehicles without a route.
---

# Moveet CLI

Moveet simulates a vehicle fleet on a real road network. `moveet run` plays one scenario file on simulated time and grades it. `moveet benchmark` plays the same scenario once per dispatch strategy. No server is needed. The same seed, scenario, map and options give the same JSON report byte for byte.

## Get the command

It is **not on npm**. Build it from a checkout (Node 22 or later):

```bash
git clone https://github.com/ivannovazzi/moveet && cd moveet
npm ci
npm run build --workspace @moveet/cli
node packages/cli/bin/moveet.mjs run dispatch-regression --vehicles 30
```

To use it in another project, pack it. The tarball has no dependencies:

```bash
npm pack --workspace @moveet/cli --pack-destination /path/to/project   # in the checkout
npm install -D ./moveet-cli-*.tgz                                      # in the project
npx moveet run my-scenario.json                                        # runs the installed copy
```

Without that install, `npx moveet` would ask the registry for an unrelated package.

As a Docker image, whose entry point is already `moveet run`:

```bash
docker build --target scenario -t moveet-scenario .          # in the checkout
docker run --rm -v "$PWD:/work" moveet-scenario my-scenario.json --junit out/junit.xml
docker run --rm -v "$PWD:/work" --entrypoint node moveet-scenario /opt/moveet/bin/moveet.mjs benchmark delivery-day
```

`moveet run --help` and `moveet benchmark --help` list every option. Two scenarios ship with the CLI: `dispatch-regression` (needs `--vehicles 30`) and `delivery-day` (brings its own vans).

## Run and read the result

```bash
moveet run my-scenario.json --network bundled --seed 7 --require-assertions \
  --report out/report.json --junit out/junit.xml --markdown out/summary.md --record-on-failure out/run.ndjson
```

| Exit | `verdict` | Meaning |
|---|---|---|
| 0 | `passed` | Every assertion held |
| 0 | `ungraded` | No assertions, so nothing was checked. `--require-assertions` turns this into a failure |
| 1 | `failed` | An assertion, a scenario action, a route search or a telemetry push failed |
| 2 | none, no report | It could not run: bad option, invalid file, stop off the map, adapter unreachable. The GitHub Action calls this `error` |

Read `verdict`, not `passed`, which is `true` for an ungraded run. A pipe hides the exit code (`moveet run x.json | tail` exits 0), so use `--report` and look at the file.

| Question | Field in the `--report` JSON |
|---|---|
| Did it pass, and why not? | `verdict`, `assertions[]` (`expected`, `actual`, `detail`), `failures[]`, `eventErrors[]` |
| Did every job finish? | `metrics.jobs.complete`, `metrics.jobs.unfinished`, `metrics.jobs.failed`, reasons in `metrics.jobs.errors` |
| How long did customers wait? | `metrics.jobs.pickupWaitSeconds` (one value per job) |
| Who was late? | `metrics.jobs.late` (past its window or `slaSeconds`, which is 900 when the job names none) |
| Any vehicle without a route at the end? | `routing.unroutedVehicles`, `routing.unroutedVehicleIds` |
| Did routing work? | `routing.failed` must be 0. `routing.noRoute` counts searches that found no way, common around a closure and harmless when `routing.unroutedVehicles` is 0 |
| Distance and empty driving? | `metrics.vehicles.totalDistanceKm`, `metrics.fleetUse.emptyKm` (on the way to a pickup), `metrics.fleetUse.otherKm` (without a job), `metrics.fleetUse.utilisation` |
| Lost time in traffic? | `metrics.traffic.signalDelaySeconds`, `metrics.traffic.maxQueue` (vehicles), over the whole fleet, with or without a job |
| Did telemetry arrive? | `telemetry.pushes`, `telemetry.failedPushes` (only with `--adapter`) |

`metrics.jobs.etaToPickupSeconds` is the estimate made at assignment. It allows for signals but not for queues, and real waits are usually 1.2 to 2.5 times longer. Set limits on the wait.

A recording replays in the Moveet UI: copy it into `apps/simulator/recordings/` and activate the map the run used.

## Write a scenario

1. Choose the map and take every position from inside it. The bundled demo map is central Nairobi, latitude -1.312 to -1.270, longitude 36.794 to 36.841.
2. Add vehicles with `spawn_vehicles` (or `--vehicles`). They get the ids `scenario-0`, `scenario-1` and so on.
3. Put them at depots with `relocate_vehicle`. Otherwise they start at random places and the result changes a lot with the seed. Vehicles without a job drive around, so even with depots a few seeds differ.
4. Add jobs and disruptions. `at` is simulated seconds from the start.
5. Leave time to finish: a 2 km job takes 5 to 15 simulated minutes including the drive to the pickup, and a vehicle that serves two jobs needs twice that. With more jobs than vehicles, the second round of customers waits for the first to end.
6. Add assertions, run a few seeds, then set each limit a little above the worst value you saw.
7. Prove each assertion can fail: `--max-seconds 300` leaves jobs unfinished, and a copy with one vehicle makes customers wait (change `count` and `vehicleTypes`, and drop the events that name the others).

Vehicles stop at signals, queue and follow each other. That is the `realistic` traffic model, the default. Put `"trafficModel": "simple"` at the top level of the scenario, or run with `TRAFFIC_MODEL=simple`, to have them ignore signals and each other, for example to compare with old runs. `simple` is the slower of the two (on average 12 km/h on the demo map, against 27), so limits found with one do not fit the other.

```json
{
  "name": "Lunch deliveries",
  "duration": 1800,
  "events": [
    { "at": 0, "action": { "type": "spawn_vehicles", "count": 2, "vehicleTypes": { "car": 2 } } },
    { "at": 0, "action": { "type": "relocate_vehicle", "vehicleId": "scenario-0", "position": [-1.283, 36.82] } },
    { "at": 0, "action": { "type": "relocate_vehicle", "vehicleId": "scenario-1", "position": [-1.2815, 36.817] } },
    { "at": 10, "action": { "type": "create_job", "strategy": "nearest",
        "pickup": { "lat": -1.2842, "lng": 36.8215, "label": "Bakery" },
        "dropoff": { "lat": -1.2854, "lng": 36.8326, "label": "Office" } } },
    { "at": 60, "action": { "type": "create_job", "strategy": "nearest",
        "pickup": { "lat": -1.2809, "lng": 36.8165 },
        "dropoff": { "lat": -1.2928, "lng": 36.8201 } } },
    { "at": 120, "action": { "type": "create_incident", "incidentType": "closure",
        "position": { "lat": -1.287, "lng": 36.825 }, "duration": 600 } }
  ],
  "assertions": [
    { "type": "all_jobs_completed" },
    { "type": "job_wait_percentile", "percentile": 100, "lessThanSeconds": 300 }
  ]
}
```

`relocate_vehicle` takes `[lat, lng]`; everything else takes `{ "lat", "lng" }`. All actions, assertions and their fields: [references/scenario-format.md](references/scenario-format.md).

## Compare dispatch strategies

```bash
moveet benchmark delivery-day --seed 1 --report out/benchmark.json
moveet benchmark delivery-day --strategies insertion,external --dispatch-url http://127.0.0.1:8080 --seed 1
```

The strategies are `nearest`, `best_eta`, `insertion` and `external` (your own dispatcher over HTTP). `external` joins by itself when there is a `--dispatch-url`. `--strategies` replaces any strategy set in the file. Exit 1 means the comparison is not fair: see `results[].problems`, usually because the fallback did part of your dispatcher's work or its plans were refused. Read `Jobs done` too: jobs that ran out of time, or that your dispatcher chose to leave waiting, do not change the exit code. One seed is one day, so compare several before naming a winner.

Vehicles without a job wait in place in a benchmark and drive around in `moveet run`. That alone can change the winner. `--idle roam` makes the benchmark behave like `run`, and `IDLE_VEHICLES=hold moveet run ...` does the opposite.

To write a dispatcher, read [references/dispatcher.md](references/dispatcher.md). It has the request, the answer and a small working example.

## Test a fleet backend through the adapter

```bash
export ADAPTER_API_TOKEN="$(cat adapter-token.txt)"
moveet run my-scenario.json --adapter http://localhost:5011 --max-seconds 60
```

After every simulated second the fleet's positions go to the adapter, which passes them to its sinks. With `--adapter` the run keeps to real time; `--pace 10` is ten times faster and `--pace 0` as fast as possible. Tokens go in the environment (`ADAPTER_API_TOKEN`, `EXTERNAL_DISPATCH_TOKEN`), never on the command line or in the URL. The assertions still grade the simulation, so check separately what your backend did. The adapter's `/health` lists its sinks and whether they are healthy. A short run fails `all_jobs_completed`, which says nothing about the pushes: read `telemetry`.

## GitHub Action

```yaml
on: pull_request
jobs:
  fleet:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ivannovazzi/moveet@main # better: a full commit SHA from main; v0.2.1 and older have no action
        with:
          scenario: tests/fleet/lunch.json
          seed: 7
          map: bundled
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: fleet-report
          path: moveet-report/
```

It writes the JSON, JUnit and Markdown reports and, on failure, a recording to `moveet-report/`, adds the summary to the job page, and fails on an ungraded run. More inputs: `vehicles`, `max-seconds`, `require-assertions`, `adapter-url`, `adapter-token` (from a secret), `pace`. It only does `moveet run`; for a benchmark, build the CLI in a step.

## Use another city

This needs `osmium-tool` and the checkout. From its root:

```bash
npx tsx apps/network/src/cli.ts prepare --geofabrik europe/monaco --bbox 7.40,43.72,7.44,43.755 --output /path/to/project/monaco.geojson
moveet run my-scenario.json --network monaco.geojson      # in the project
```

`--bbox` is west,south,east,north. `--geofabrik` is a path on download.geofabrik.de; pick the smallest extract that holds the box, since it is downloaded whole. The path is right when `https://download.geofabrik.de/<path>.html` opens. `--dry-run` shows the steps without downloading. The map is ready at `Network ready`. Then change every position in the scenario and find new limits.

## When a run goes wrong

| You see | Cause and fix |
|---|---|
| `Vehicles: 0`, `Waiting for an available vehicle` | No fleet. Add `spawn_vehicles` or `--vehicles` |
| `scenario positions are outside the map` | Wrong `--network`, or a typo. Also check that lat and lng are not swapped. `--allow-off-map` is no fix: it moves a near stop to the map's edge and jobs further out are refused |
| `NOT GRADED` | Add assertions |
| Jobs `unfinished`, none failed | Too little time. Raise `duration`, shorten the trips or add vehicles |
| `cut off from the main road network` | No connected road within 500 m of the stop. Move it onto a street |
| `No vehicle could reach this pickup` | No route to the pickup **or on to the dropoff**, for example past a closure, or for a truck or bus that may not use residential streets. Move the stop or change the vehicle |
| `passed` with 0 jobs or 0 vehicles | `all_jobs_completed`, `late_jobs` and `no_stranded_vehicles` hold when there is nothing to count, and `late_jobs` also when the deadline falls after `duration`. Add `job_wait_percentile`, which fails without jobs |
| `Unknown vehicle type` (exit 2) | Use `car`, `truck`, `motorcycle`, `ambulance` or `bus` |
| Times changed after an update of Moveet | Older versions had only the `simple` traffic model. Find new limits, or set `trafficModel` |
| Vehicles still unrouted at the end | One or two can be between routes. More than a tenth (`routing.warning`) points to the map: a small clip or one that was not pruned. Use a larger `--bbox` |
| `worker bundle not found` | Incomplete build. Run `npm run build --workspace @moveet/cli` again |
| Different results in the checkout and elsewhere | Without `--network` the CLI uses the active map in `data/maps` of the current directory, if there is one. Pass `--network bundled` |
| Passes on one seed only | Random starts or tight limits. Use depots (step 3) and check the limits on several seeds |
