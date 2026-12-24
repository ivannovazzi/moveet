# Scenario format

```text
{ "name": string, "duration": seconds, "events": [{ "at": seconds, "action": {...} }], "assertions": [...] }
```

`description` and `city` are optional notes and change nothing. An optional `"trafficModel"` picks how vehicles drive: `realistic` (default: they stop at signals and queue) or `simple`. An event whose `at` is past `duration` never happens. Unknown action or assertion types stop the run with exit 2, but a misspelt optional field is ignored without a word, so copy the names from here.

## Actions

One of each, with every field most scenarios need:

```json
[
  { "type": "spawn_vehicles", "count": 3, "vehicleTypes": { "car": 2, "truck": 1 }, "capacity": 6 },
  { "type": "relocate_vehicle", "vehicleId": "scenario-0", "position": [-1.283, 36.82] },
  { "type": "create_job", "strategy": "insertion", "demand": 2, "slaSeconds": 1800,
    "pickup": { "lat": -1.2842, "lng": 36.8215, "label": "Bakery", "serviceSeconds": 60, "window": { "startSeconds": 0, "endSeconds": 900 } },
    "dropoff": { "lat": -1.2854, "lng": 36.8326 } },
  { "type": "dispatch", "vehicleId": "scenario-0", "waypoints": [{ "lat": -1.2842, "lng": 36.8215, "dwellTime": 60 }] },
  { "type": "create_incident", "incidentType": "closure", "position": { "lat": -1.287, "lng": 36.825 }, "duration": 600 },
  { "type": "clear_incidents" },
  { "type": "set_weather", "condition": "rain" },
  { "type": "set_traffic_profile", "name": "rush", "timeRanges": [{ "start": 7, "end": 10, "demandMultiplier": 2, "affectedHighways": ["primary", "secondary"] }] },
  { "type": "set_options", "options": { "maxSpeed": 40 } },
  { "type": "add_condition", "condition": { "id": "breakdown", "target": { "vehicleIds": ["scenario-1"] }, "park": {}, "durationMs": 300000 } },
  { "type": "remove_condition", "id": "breakdown" }
]
```

- `spawn_vehicles`: types are `car`, `truck`, `motorcycle`, `ambulance`, `bus`. When `vehicleTypes` is given its numbers decide and `count` is ignored, so keep them equal; without it every vehicle is a car. Trucks and buses avoid residential streets, so they cannot reach every stop. `capacity` is the total `demand` a vehicle carries at once; the defaults are car 4, truck 20, motorcycle 1, ambulance 1, bus 40. Ids go on counting over several of these events.
- `create_job`: `strategy` is `nearest`, `best_eta`, `insertion`, `external` or `manual` (which needs `vehicleId`). `nearest` and `best_eta` give a vehicle one job at a time; `insertion` lets it carry several. Without `strategy` a job uses `nearest`, or `external` when there is a dispatcher URL. `--strategy` and a benchmark replace whatever the file says. `window` counts from the creation of the job.
- `create_incident`: `accident`, `closure` or `construction`. Only a closure blocks the road; the others slow it.
- `set_weather`: `clear`, `light_rain`, `rain`, `snow`, `ice`, `fog`, `wind`, or a speed `factor` between 0 and 1.
- `set_traffic_profile`: `start` and `end` are hours of the day. A run starts at 07:00.
- `add_condition`: `park` stops the vehicle; `faults` breaks its GPS device instead. `target` takes `vehicleIds`, `vehicleTypes` or `"all": true`.

## Assertions

```json
[
  { "type": "all_jobs_completed" },
  { "type": "job_completion_rate", "atLeast": 0.95 },
  { "type": "job_failures", "atMost": 0 },
  { "type": "job_wait_percentile", "percentile": 95, "lessThanSeconds": 600 },
  { "type": "late_jobs", "atMost": 2 },
  { "type": "job_eta_percentile", "percentile": 95, "leg": "pickup", "lessThanSeconds": 300 },
  { "type": "no_stranded_vehicles", "idleSeconds": 300 },
  { "type": "fleet_avg_speed", "atLeastKph": 10 },
  { "type": "dispatch_fallbacks", "atMost": 0 }
]
```

- `job_wait_percentile` measures the real wait from the creation of the job (or the opening of its window) to the arrival of the vehicle. A job never picked up counts until the end of the run. Percentile 100 is the longest wait.
- `job_eta_percentile` measures the estimate at assignment, for `pickup` or `dropoff`.
- `late_jobs` counts jobs past a `window` or their `slaSeconds`. A job that names no `slaSeconds` gets 900.
- `dispatch_fallbacks` fails when the fallback had to do your dispatcher's work.
- Defaults: `job_failures`, `late_jobs` and `dispatch_fallbacks` allow 0, `idleSeconds` is 120, `percentile` is 95.
- Any assertion takes a `label`, which becomes the test name in the reports.
