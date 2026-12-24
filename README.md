<img src="apps/ui/public/moveet.svg" alt="" width="72" height="72">

# Moveet

[![CI](https://github.com/ivannovazzi/moveet/actions/workflows/ci.yml/badge.svg)](https://github.com/ivannovazzi/moveet/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D26-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)

Moveet drives simulated vehicles over real OpenStreetMap road networks and streams their positions in real time. Vehicles route with A\*, slow for traffic and turns, reroute around incidents, and cross geofences. A WebGL map renders the whole fleet without a tile provider.

Use it to develop against a fleet API before real vehicles exist, to load-test a telemetry pipeline, or to replay a scripted scenario in CI.

<!-- Screenshot goes here -->

## Quick start

You need Node.js ≥ 26. The simulator keeps its road networks in a map library (`apps/simulator/data/maps/`) and starts on a small bundled demo map when it has nothing else.

```bash
npm install
npm run dev:sim     # simulator on :5010
npm run dev:ui      # UI on :5012, in a second terminal
```

Open [http://localhost:5012](http://localhost:5012). The simulator runs standalone with synthetic vehicles — the adapter is optional.

No road network yet? Build one for any city with the [network CLI](apps/network/):

```bash
npx tsx apps/network/src/cli.ts prepare nairobi
```

This downloads OSM data from Geofabrik, clips a bounding box, keeps the drivable road classes, and writes GeoJSON straight into `apps/simulator/data/`. It needs [osmium-tool](https://osmcode.org/osmium-tool/) ≥ 1.14 installed locally, and runs offline after the first download. The simulator picks the file up on its first start; the [network README](apps/network/#quick-start) says how to add it to a library already in use.

Prefer Docker? Skip the build entirely:

```bash
curl -O https://raw.githubusercontent.com/ivannovazzi/moveet/main/docker-compose.ghcr.yml
docker compose -f docker-compose.ghcr.yml up
```

The images do not bundle a road network, so mount your own GeoJSON or edit the volume in the compose file.

## What it does

**Routing that respects the map.** A\* with a landmark heuristic over a bidirectional road graph, honouring turn restrictions, roundabouts, and road-class access rules. Routes cache, and invalidate when an incident lands on them.

**Motion that looks real.** Five vehicle types with distinct speed and acceleration profiles, BPR congestion, rush-hour and night demand curves, vehicles that stop at traffic signals and queue behind each other, and surface-smoothness penalties.

**A map with no tile provider.** deck.gl and luma.gl draw roads, vehicles, routes, heat-zone contours, POIs, incidents, geofences, and breadcrumb trails as GPU layers over a Web Mercator viewport. No Leaflet, no Mapbox, no API key.

**Operator controls.** Dispatch jobs with two map clicks and watch them through the full pickup-to-dropoff lifecycle with per-leg ETAs and SLA tracking. Draw geofences, create incidents and see vehicles reroute live, group vehicles into fleets, and search roads and POIs from a ⌘K palette.

**Faults on purpose.** Inject frozen GPS, clock skew, duplicate and out-of-order messages, battery death, and teleport spoofing per vehicle — reproducible under a fixed seed, so a consumer can be tested against bad data deliberately.

**Conditions and start points.** Stack several situations on the same vehicles at once (weak signal with store-and-forward, GPS drift, low battery, a slower reporting cadence, parked in place), per vehicle, fleet, type or a seeded share of the fleet, for a set time or until removed. Spawn vehicles at given coordinates and move them at runtime.

**Sessions you can replay.** Record to NDJSON and replay with pause, seek, and 1×/2×/4× speed. Scenarios run headlessly with assertions and a pass/fail grade, which makes them usable as CI tests. The dashboard edits the same files, grades live runs with the same rules, and compares two runs side by side.

**Somewhere to send it all.** The optional adapter pushes telemetry to an external system through hot-swappable sink plugins — GraphQL, REST, Kafka/Redpanda, MQTT, Redis, webhook, or stdout — configured by env var or at runtime over its REST API.

## Use it in CI

Write a scenario with assertions, commit it, and let the build fail when they stop holding. This repo does the same with [`dispatch-regression`](apps/simulator/data/scenarios/dispatch-regression.json).

```yaml
- uses: actions/checkout@v7
- uses: ivannovazzi/moveet@main # pin a release tag or a commit
  with:
    scenario: tests/fleet/morning-dispatch.json
    seed: 7
    vehicles: 30
    map: tests/fleet/network.geojson # leave out to use the bundled demo map
- uses: actions/upload-artifact@v7
  if: always()
  with:
    name: fleet-report
    path: moveet-report/ # JSON, JUnit and Markdown, plus a recording if the run failed
```

The Markdown report also goes to the job summary. A scenario without assertions fails unless you set `require-assertions: false`, because it graded nothing. The other inputs are in [`action.yml`](action.yml).

Outside GitHub Actions, use the `moveet` command. It is not on npm yet, so build it from a checkout, as a package or as an image:

```bash
npm ci && npm pack --workspace @moveet/cli   # then: npm install -D ./moveet-cli-<version>.tgz
npx moveet run my-scenario.json --seed 7 --vehicles 30 --junit junit.xml

docker build --target scenario -t moveet-scenario .
docker run --rm -v "$PWD:/work" moveet-scenario my-scenario.json --junit junit.xml
```

Coding agents can learn the command from the [`moveet-cli` skill](.claude/skills/moveet-cli/SKILL.md). Claude Code loads it by itself in this repo; for another project, copy it with `cp -r .claude/skills/moveet-cli <project>/.claude/skills/`.

To test the system behind the adapter, add `--adapter http://localhost:5011`. The run then keeps to real time and pushes the fleet's telemetry through the adapter's sinks. The assertions still grade the simulation; what your system did with the telemetry is for your own checks.

[`apps/simulator/README.md`](apps/simulator/README.md#scenario-harness-scenario-as-code-with-assertions) lists every option, exit code and assertion.

To test your own dispatch algorithm, put it behind an HTTP endpoint and compare it with the built-in strategies on the same seeded day: `moveet benchmark delivery-day --dispatch-url http://127.0.0.1:8080`. The request and answer are described under [Bring your own dispatcher](apps/simulator/README.md#bring-your-own-dispatcher), with a small example to start from.

## Architecture

```mermaid
flowchart TD
    NET["<b>apps/network</b><br/>OSM CLI pipeline<br/>(offline, one-time)"]
    UI["<b>apps/ui</b><br/>React 19 · deck.gl · Vite<br/>:5012"]
    SIM["<b>apps/simulator</b><br/>Express · ws · Turf.js<br/>:5010"]
    ADP["<b>apps/adapter</b><br/>Express · plugin manager<br/>:5011"]
    EXT["External system<br/><i>GraphQL · Kafka · REST · …</i>"]

    NET -- "GeoJSON road network" --> SIM
    UI -- "REST + WebSocket" --> SIM
    SIM -- "GET /vehicles<br/>POST /sync" --> ADP
    ADP -- "source / sink plugins" --> EXT
```

The **simulator** is the core. It builds a routable graph from GeoJSON, moves vehicles on per-vehicle interval timers, and serves a REST API plus a WebSocket feed. Everything else is optional around it.

The **UI** renders that feed on a WebGL canvas. The **adapter** bridges to an external fleet system. The **network** CLI is an offline one-time step that produces the GeoJSON.

| Package | Path | Tech | Port |
| --- | --- | --- | --- |
| **network** | [`apps/network/`](apps/network/) | Commander · osmium-tool | CLI |
| **simulator** | [`apps/simulator/`](apps/simulator/) | Express 4 · ws 8 · Turf.js 7 | 5010 |
| **adapter** | [`apps/adapter/`](apps/adapter/) | Express 4 | 5011 |
| **ui** | [`apps/ui/`](apps/ui/) | React 19 · deck.gl 9 · Vite · Tailwind v4 | 5012 |

[`packages/cli`](packages/cli/) bundles the simulator's scenario runner into the `moveet` command. Two workspace packages carry cross-app code. [`@moveet/shared-types`](packages/shared-types/) owns the contracts — the WebSocket message union and the REST DTOs — so a payload change fails to compile on the other side. [`@moveet/server-kit`](packages/server-kit/) holds the shared server runtime: correlation-id and error middleware, a pino logger with secret redaction, and a retrying HTTP client.

Each package has its own README with deeper notes.

## API

The REST and WebSocket surfaces are specified, and CI fails if either drifts from the code:

- [`apps/simulator/openapi.yaml`](apps/simulator/openapi.yaml) — the REST surface
- [`apps/simulator/asyncapi.yaml`](apps/simulator/asyncapi.yaml) — the WebSocket message union
- `npm run check:api-specs` — verifies both against the implementation

Read those rather than a table in a README, which is how the previous one went stale. The simulator serves browsable docs at [`/api-docs`](http://localhost:5010/api-docs) while running, and [`apps/simulator/README.md`](apps/simulator/README.md) walks through the endpoints with examples.

## Configuration

Each app reads its own `.env`. The settings you are most likely to change:

| Variable | Default | What it does |
| --- | --- | --- |
| `MAPS_DIR` | `./data/maps` | Map library root; the active map is picked at runtime (`GET /maps`, `POST /maps/:id/activate`) |
| `VEHICLE_COUNT` | `70` | Vehicles to spawn |
| `UPDATE_INTERVAL` | `500` | Position broadcast interval (ms) |
| `HOST` | `127.0.0.1` | Interface the simulator and the adapter bind to |
| `CORS_ORIGINS` | local UI | Browser origins allowed to call the APIs and open WebSockets |
| `API_TOKEN` | _(empty)_ | Require this bearer token on REST and WebSocket |
| `ADAPTER_URL` | _(empty)_ | Set it to enable adapter sync |
| `WS_TRANSPORT` | `inprocess` | `redis` moves fan-out to a standalone gateway |

Both servers accept connections from your own machine only, and from browsers only when the page is the local UI. Before exposing them, set `API_TOKEN` and `CORS_ORIGINS`; see [Access control](apps/simulator/README.md#access-control). The compose files publish their ports on `127.0.0.1`; `MOVEET_BIND_ADDRESS` changes that.

Speed, acceleration, turn thresholds, heat-zone penalties, and the adapter's source and sink plugin config are documented in full in [`apps/simulator/README.md`](apps/simulator/README.md) and [`apps/adapter/README.md`](apps/adapter/README.md).

## Development

```bash
npm test              # every workspace, via Turborepo
npm run type-check
npm run lint
npm run check:api-specs
```

Tests run on Vitest across all six workspaces, with coverage thresholds enforced in CI. Both Node services expose Prometheus metrics at `/metrics`, and an `x-request-id` flows end to end, through the adapter and into the telemetry envelope as `correlation_id`.

To build the images from source instead of pulling them:

```bash
docker compose up --build
```

All three targets — `simulator`, `adapter`, `ui` — come from the single workspace-aware root `Dockerfile`. To scale WebSocket fan-out onto a standalone gateway backed by Redis, enable the optional `scale` profile:

```bash
WS_TRANSPORT=redis REDIS_URL=redis://redis:6379 docker compose --profile scale up --build
```

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR. Security policy is in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Ivan Novazzi
