<img src="apps/ui/public/moveet.svg" alt="" width="72" height="72">

# Moveet

[![CI](https://github.com/ivannovazzi/moveet/actions/workflows/ci.yml/badge.svg)](https://github.com/ivannovazzi/moveet/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D26-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.0-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Release](https://img.shields.io/github/v/release/ivannovazzi/moveet)](https://github.com/ivannovazzi/moveet/releases/latest)
[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)

Moveet drives simulated vehicles over real OpenStreetMap road networks and streams their positions in real time. Vehicles stop at traffic lights, queue, keep their distance, reroute around incidents and cross geofences. A WebGL dashboard renders the whole fleet without a tile provider.

Use it to develop against a fleet API before real vehicles exist, to load-test a telemetry pipeline, to compare dispatch algorithms on the same day of work, or to run a scripted fleet scenario in CI.

![The Moveet dashboard: vehicles, traffic colours and signals on a tilted map of the bundled demo network](.github/assets/dashboard.jpg)

## Quick start

You need Node.js ≥ 26.

```bash
npm install
npm run dev:sim     # simulator on :5010
npm run dev:ui      # UI on :5012, in a second terminal
```

Open [http://localhost:5012](http://localhost:5012) and press `Space` to start. The simulator runs standalone with synthetic vehicles on a small bundled demo map, so the adapter is optional.

Or run the published images, for amd64 and arm64:

```bash
curl -O https://raw.githubusercontent.com/ivannovazzi/moveet/main/docker-compose.ghcr.yml
docker compose -f docker-compose.ghcr.yml up
```

### Use your own city

Open Session, then Maps in the dashboard, and pick an area anywhere in the world. The simulator downloads the OpenStreetMap extract from Geofabrik, builds the road network with its heights, water, parks and 3D buildings, and adds it to its map library. You can switch maps without a restart. Builds need [osmium-tool](https://osmcode.org/osmium-tool/) ≥ 1.14, which the Docker image includes.

To prepare a road network from the command line, use the [network CLI](apps/network/):

```bash
npx tsx apps/network/src/cli.ts prepare nairobi
```

This writes GeoJSON into `apps/simulator/data/`, and works offline once the extract is downloaded. The simulator imports the file on its first start; the [network README](apps/network/#quick-start) says how to add it to a library already in use.

## What it does

### Simulation

- Routing uses a customizable contraction hierarchy, and honours turn restrictions, one-way roads and road-class access rules. It runs in worker threads on a WebAssembly kernel, with a TypeScript fallback that returns the same routes. A\* with a landmark heuristic is there as an alternative.
- In the default traffic model, vehicles follow each other with the Intelligent Driver Model, stop at the signals and signs mapped in OpenStreetMap, give way on roundabouts and overtake only where there is a second lane. Gridlock is detected and cleared. A simpler model is one setting away.
- There are five vehicle types with their own speed and acceleration, and demand follows rush hours and nights. Live weather and speeds learned per road are optional.
- ETAs count road speeds, turns, signals, weather and service time at the stops before. They do not predict queues.
- The clock can run faster than real time. Vehicles, jobs, incidents and scenarios all follow it.

### Dashboard

- deck.gl and luma.gl draw everything on the GPU, with no Leaflet, Mapbox or API key: roads with lanes, traffic colours per direction, signals, water, parks, 3D buildings, and vehicles in their lanes on the side their country drives on.
- It is built for fleets of 10,000 vehicles. Positions arrive as binary WebSocket frames, and only the visible area is sent at the full rate.
- You can dispatch vehicles, place jobs, draw geofences and heat zones, close roads, group vehicles into fleets, follow one vehicle, and search everything with ⌘K. A vehicle that stands still says why.
- It works from the keyboard (press `?` for the list) and on a phone.

### Jobs and dispatch

Jobs have a pickup, a dropoff, a load, time windows and an SLA. Assign them by hand, with a built-in strategy (`nearest`, `best_eta` or `insertion`), or [with your own dispatcher](#compare-dispatch-algorithms) over HTTP.

### Bad data on purpose

Give any vehicle frozen GPS, clock skew, duplicate or out-of-order messages, a dying battery or teleport spoofing. Conditions such as weak signal with store-and-forward, GPS drift or slow reporting can be stacked on a vehicle, a fleet, a type or a share of the fleet, for a set time or until removed. Under a fixed seed the faults are reproducible.

### Recordings and scenarios

Record a run to NDJSON and replay it with pause, seek and speed control. Scenarios are JSON files with a timeline and assertions. The dashboard's test lab edits them, runs them live or in the background, shows which assertions held, and compares two runs side by side. The same files run headlessly in CI.

### Integrations

The optional adapter reads the fleet from GraphQL, REST, MySQL, PostgreSQL or a static list, and pushes telemetry to GraphQL, REST, Kafka/Redpanda, MQTT, RabbitMQ, NATS, Redis (Pub/Sub and Streams), PostgreSQL, a webhook or stdout. Several sinks can run at once. Configure them with environment variables or a JSON file, or change them at runtime over its REST API.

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

## Compare dispatch algorithms

Put your dispatcher behind an HTTP endpoint and run it against the built-in strategies on the same seeded day:

```bash
npx moveet benchmark delivery-day --dispatch-url http://127.0.0.1:8080
```

One seed is one day, so try several before drawing conclusions. [Bring your own dispatcher](apps/simulator/README.md#bring-your-own-dispatcher) describes the request and the answer, and [`dispatcher.mjs`](apps/simulator/examples/dispatcher.mjs) is a small example to start from.

## Architecture

```mermaid
flowchart TD
    NET["<b>apps/network</b><br/>OSM pipeline<br/>CLI or library"]
    UI["<b>apps/ui</b><br/>React 19 · deck.gl · Vite<br/>:5012"]
    SIM["<b>apps/simulator</b><br/>Express · ws · Turf.js<br/>:5010"]
    ADP["<b>apps/adapter</b><br/>Express · plugin manager<br/>:5011"]
    EXT["External system<br/><i>GraphQL · Kafka · REST · …</i>"]

    NET -- "GeoJSON road network" --> SIM
    UI -- "REST + WebSocket" --> SIM
    SIM -- "GET /vehicles<br/>POST /sync" --> ADP
    ADP -- "source / sink plugins" --> EXT
```

The **simulator** is the core. It builds a routable graph from GeoJSON, advances the clock, vehicles, traffic and jobs together in one engine, and serves a REST API plus a WebSocket feed. Everything else is optional around it.

The **UI** renders that feed on a WebGL canvas. The **adapter** bridges to an external fleet system. The **network** pipeline produces the GeoJSON, from its CLI or when the simulator builds a map.

| Package | Path | Tech | Port |
| --- | --- | --- | --- |
| **network** | [`apps/network/`](apps/network/) | Commander · osmium-tool | none (CLI) |
| **simulator** | [`apps/simulator/`](apps/simulator/) | Express 5 · ws 8 · Turf.js 7 | 5010 |
| **adapter** | [`apps/adapter/`](apps/adapter/) | Express 5 | 5011 |
| **ui** | [`apps/ui/`](apps/ui/) | React 19 · deck.gl 9 · Vite 8 · Tailwind v4 | 5012 |

[`packages/cli`](packages/cli/) bundles the simulator's scenario runner into the `moveet` command. Two workspace packages carry cross-app code. [`@moveet/shared-types`](packages/shared-types/) owns the contracts (the WebSocket messages, the binary vehicle frame and the REST DTOs), so a payload change fails to compile on the other side. [`@moveet/server-kit`](packages/server-kit/) holds the shared server runtime: correlation-id and error middleware, access control, a pino logger with secret redaction, and a retrying HTTP client.

Each app has its own README with deeper notes.

## API

The REST and WebSocket surfaces are specified, and CI fails if either drifts from the code:

- [`apps/simulator/openapi.yaml`](apps/simulator/openapi.yaml): the REST surface
- [`apps/simulator/asyncapi.yaml`](apps/simulator/asyncapi.yaml): the WebSocket message union
- `npm run check:api-specs` verifies both against the implementation

The simulator serves browsable docs at [`/api-docs`](http://localhost:5010/api-docs) while running, and [`apps/simulator/README.md`](apps/simulator/README.md) walks through the endpoints with examples.

## Configuration

Each app reads its own `.env`. The settings you are most likely to change:

| Variable | Default | What it does |
| --- | --- | --- |
| `MAPS_DIR` | `./data/maps` | Map library root; the active map is picked at runtime (`GET /maps`, `POST /maps/:id/activate`) |
| `VEHICLE_COUNT` | `70` | Vehicles to spawn |
| `TRAFFIC_MODEL` | `realistic` | `simple` ignores signals and other vehicles |
| `UPDATE_INTERVAL` | `500` | Position broadcast interval (ms) |
| `HOST` | `127.0.0.1` | Interface the simulator and the adapter bind to |
| `CORS_ORIGINS` | local UI | Browser origins allowed to call the APIs and open WebSockets |
| `API_TOKEN` | _(empty)_ | Require this bearer token on REST and WebSocket |
| `ALLOW_MAP_BUILDS` | `true` | Let clients build new maps |
| `EXTERNAL_DISPATCH_URL` | _(empty)_ | Your own dispatcher |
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

Tests run on Vitest in every workspace. CI also enforces coverage thresholds, checks the API specs, audits dependencies, runs a scenario and smoke-tests the compose stack. Both Node services expose Prometheus metrics at `/metrics`, and an `x-request-id` flows end to end, through the adapter and into the telemetry envelope as `correlation_id`.

To build the images from source instead of pulling them:

```bash
docker compose up --build
```

Every image comes from the single root `Dockerfile`. To scale WebSocket fan-out onto a standalone gateway backed by Redis, enable the optional `scale` profile:

```bash
WS_TRANSPORT=redis REDIS_URL=redis://redis:6379 docker compose --profile scale up --build
```

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR. Security policy is in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Ivan Novazzi
